import * as z from "zod";
import {
  executeOnConnection,
  unlinkSftpOnce,
  writeSftpOnce,
} from "./channel.ts";
import { connectionFor, withConnection } from "./connection.ts";
import type { SshProfile } from "./profiles.ts";
import { ensureRunner, runnerInvocation } from "./runner-install.ts";
import { buildRunnerRequest } from "./runner.ts";
import {
  assertOk,
  SshTimeoutSchema,
  type RemoteRunResult,
  type SshStepOutput,
} from "./step.ts";
import { FileModeSchema, GidSchema, UidSchema } from "./unix.ts";

/**
 * Transport primitives beneath every resource kind. Remote operations share
 * SSH2 connections, pin the Tailscale SSH host key, and must run inside
 * `ctx.run(...)` so Restate journals each invocation and result. Never return
 * secret values from a run step.
 *
 * The transport knows nothing about which hosts exist: a connection profile
 * names the target, and the `Ssh` model owns the profiles.
 */

/**
 * Run one step through the installed runner, optionally forwarding UTF-8
 * stdin. The profile's privilege wraps the runner process.
 */
export function exec(
  profile: SshProfile,
  step: SshStepOutput & { stdin?: string },
): Promise<RemoteRunResult> {
  const { stdin, timeoutSec } = step;
  return withConnection(profile, async (connection) => {
    await ensureRunner(connection, profile);
    return executeOnConnection(connection, {
      command: runnerInvocation(profile),
      timeoutSec,
      maxBuffer: (stdin === undefined ? 16 : 1) * 1024 * 1024,
      stdin,
      request: buildRunnerRequest(step),
    });
  });
}

/** File placement options shared by the SSH model and transport. */
export const SshWriteFileOptionsSchema = z.strictObject({
  /** Octal file mode applied by `install`, e.g. `0644`. */
  mode: FileModeSchema.default("0600"),
  /** Numeric remote user/group IDs. */
  owner: UidSchema.optional(),
  group: GidSchema.optional(),
  /** Wall-clock limit of the write, in seconds. */
  timeoutSec: SshTimeoutSchema,
});

type SshWriteFileOptions = z.output<typeof SshWriteFileOptionsSchema>;

/**
 * Write a file on the target host.
 *
 * The content is staged over SFTP in /tmp as the SSH user and then copied
 * into place by a privileged `install` that carries the mode, owner, and
 * group in one step, so the destination is owned by its declared owner from
 * the moment it is created. The staging file is removed afterwards.
 *
 * The placement is not atomic: /tmp is a different filesystem than the
 * destination, so a reader may observe a partially written file during the
 * copy, and an interrupted copy leaves a truncated file until the next
 * apply heals it. Nothing reads these files mid-apply; the reloads that
 * consume them run after apply completes.
 */
export async function writeFile(
  profile: SshProfile,
  remotePath: string,
  content: string,
  { mode, owner, group, timeoutSec }: SshWriteFileOptions,
): Promise<void> {
  await withStagedUpload(profile, content, timeoutSec, async (staging) => {
    const result = await exec(profile, {
      run: {
        argv: [
          "install",
          "-m",
          mode,
          ...(owner === undefined ? [] : ["-o", owner]),
          ...(group === undefined ? [] : ["-g", group]),
          "--",
          staging,
          remotePath,
        ],
      },
      timeoutSec,
      okExitCodes: [],
    });
    assertOk("install", result);
  });
}

async function withStagedUpload(
  profile: SshProfile,
  content: string,
  timeoutSec: number,
  place: (path: string) => Promise<void>,
): Promise<void> {
  const staging = `/tmp/labbo-upload-${crypto.randomUUID()}`;
  const data = Buffer.from(content, "utf8");
  let cleanupFailed = false;
  try {
    await withConnection(profile, (connection) =>
      writeSftpOnce(connection, staging, data, timeoutSec),
    );
    await place(staging);
  } finally {
    try {
      await withConnection(profile, (connection) =>
        unlinkSftpOnce(connection, staging),
      );
    } catch {
      cleanupFailed = true;
    }
  }
  if (cleanupFailed) {
    throw new Error("Unable to remove staged SSH upload");
  }
}

/**
 * Verify that the target is reachable and that its host key still matches the
 * pinned fingerprint. A mismatching host key fails the connection.
 */
async function probeHost(profile: SshProfile): Promise<void> {
  await connectionFor(profile);
}

/**
 * Transport operations the `Ssh` model needs.
 *
 * The model depends on this interface, not on the ssh2 client, so the model
 * can be exercised without a network and without the deployment configuration.
 */
export interface SshTransport {
  /** Run one step on the target host with optional resolved stdin. */
  exec: typeof exec;
  /** Write a file on the target host, staged and moved into place. */
  writeFile: typeof writeFile;
  /** Verify that the target host is reachable and its host key is pinned. */
  probe(profile: SshProfile): Promise<void>;
}

/** The transport backed by the ssh2 client. */
export const nodeSshTransport: SshTransport = {
  exec,
  writeFile,
  probe: probeHost,
};
