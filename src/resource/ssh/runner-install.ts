import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { digestFromShaOutput, sha256 } from "../../checksum.ts";
import { executeOnConnection, writeSftpOnce } from "./channel.ts";
import type { PooledConnection } from "./connection.ts";
import type { SshProfile } from "./profiles.ts";

/** The runner source as shipped in this repository. */
export const RUNNER_SOURCE_PATH = fileURLToPath(
  new URL("../../../runner/offswamp_runner.py", import.meta.url),
);

let cachedRunnerBytes: Buffer | undefined;
let cachedRunnerSha256: string | undefined;

/** The runner bytes shipped in this repository. */
export function runnerBytes(): Buffer {
  cachedRunnerBytes ??= readFileSync(RUNNER_SOURCE_PATH);
  return cachedRunnerBytes;
}

/** sha256 of the runner bytes, hex encoded. */
export function runnerSha256(): string {
  cachedRunnerSha256 ??= sha256(runnerBytes());
  return cachedRunnerSha256;
}

/**
 * Use the configured path or the default for the profile's privilege.
 * The privileged runner must live in a root-owned location.
 */
function runnerPath(profile: SshProfile): string {
  return (
    profile.runnerPath ??
    (profile.sudo
      ? "/usr/local/lib/offswamp/runner.py"
      : "~/.local/lib/offswamp/runner.py")
  );
}

/** Quote a transport-owned path as a single literal POSIX shell word. */
export function shlexQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function sudoPrefix(profile: SshProfile): string {
  return profile.sudo ? "sudo -n " : "";
}

/** The profile wraps the runner process; the runner never escalates its child. */
export function runnerInvocation(profile: SshProfile): string {
  return `${sudoPrefix(profile)}python3 ${shlexQuote(runnerPath(profile))}`;
}

/** Constant staging path of one runner install; derived from the digest. */
export function runnerStagingPath(digest: string): string {
  return `/tmp/.offswamp-runner.${digest.slice(0, 8)}`;
}

/** The bootstrap command that reports the installed runner's digest. */
export function runnerDigestCheck(profile: SshProfile): string {
  return `${sudoPrefix(profile)}sha256sum -- ${shlexQuote(runnerPath(profile))}`;
}

/** On a privileged profile, install and verify the runner as root. */
export function runnerInstallCommands(
  profile: SshProfile,
  staging: string,
): string[] {
  const path = runnerPath(profile);
  const directory = dirname(path);
  const sudo = sudoPrefix(profile);
  const ownership = profile.sudo ? "-o 0 -g 0 " : "";
  return [
    `${sudo}install -d -m 0755 -- ${shlexQuote(directory)}`,
    `${sudo}install -m 0755 ${ownership}-- ${shlexQuote(staging)} ${shlexQuote(path)}`,
    `rm -f -- ${shlexQuote(staging)}`,
  ];
}

const BOOTSTRAP_TIMEOUT_SEC = 60;

interface RunnerInstallation {
  verifiedDigest?: string;
  /** Latest install attempt, settled either way. */
  pending?: Promise<void>;
}

const installations = new WeakMap<PooledConnection, RunnerInstallation>();

/** Verify the shipped runner bytes, serializing installs per connection. */
export async function ensureRunner(
  connection: PooledConnection,
  profile: SshProfile,
): Promise<void> {
  const digest = runnerSha256();
  let installation = installations.get(connection);
  if (installation === undefined) {
    installation = {};
    installations.set(connection, installation);
  }
  if (installation.verifiedDigest === digest) return;

  const digestCheck = runnerDigestCheck(profile);
  const verify = await bootstrapExec(connection, digestCheck);
  if (verify.exitCode === 0 && digestFromShaOutput(verify.stdout) === digest) {
    installation.verifiedDigest = digest;
    return;
  }
  const attempt = (installation.pending ?? Promise.resolve()).then(() =>
    installRunner(connection, profile, digest, digestCheck),
  );
  installation.pending = attempt.then(
    () => undefined,
    () => undefined,
  );
  await attempt;
  installation.verifiedDigest = digest;
}

/** Bootstrap commands use a separate deadline and output limit. */
function bootstrapExec(connection: PooledConnection, command: string) {
  return executeOnConnection(connection, {
    command,
    timeoutSec: BOOTSTRAP_TIMEOUT_SEC,
    maxBuffer: 1024 * 1024,
  });
}

/** Stage the runner bytes over SFTP, install them, and verify the result. */
async function installRunner(
  connection: PooledConnection,
  profile: SshProfile,
  digest: string,
  digestCheck: string,
): Promise<void> {
  const staging = runnerStagingPath(digest);
  await writeSftpOnce(
    connection,
    staging,
    runnerBytes(),
    BOOTSTRAP_TIMEOUT_SEC,
  );
  for (const command of runnerInstallCommands(profile, staging)) {
    const result = await bootstrapExec(connection, command);
    if (result.exitCode !== 0) {
      throw new Error(
        `runner bootstrap failed on ${connection.target}: ${command} exited ` +
          `${result.exitCode}: ${result.stderr.trim()}`,
      );
    }
  }
  const verify = await bootstrapExec(connection, digestCheck);
  if (verify.exitCode !== 0 || digestFromShaOutput(verify.stdout) !== digest) {
    throw new Error(
      `the runner install on ${connection.target} did not converge; ` +
        `expected sha256 ${digest}`,
    );
  }
}
