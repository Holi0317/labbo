import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as yaml from "yaml";
import * as z from "zod";
import * as zu from "../../zod-utils/index.ts";

/** Connection profile of one SSH target. */
const SshProfileSchema = z.strictObject({
  /** Host name or address of the target. */
  host: z.string().min(1),
  /** TCP port of the SSH service. */
  port: zu.port().default(22),
  /** Remote user name. */
  user: z.string().min(1),
  /** Pinned host key fingerprint, `SHA256:<base64 of the sha256 digest>`. */
  hostKeyFingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
  /**
   * Limit of the connection establishment, in seconds.
   *
   * The limit covers connecting, the key exchange, and the authentication.
   * A host behind Tailscale SSH authenticates interactively, so the window
   * has to be long enough to complete that authentication.
   */
  connectTimeoutSec: z.number().int().positive().default(30),
  /**
   * Whether remote commands on this target run through `sudo -n`.
   *
   * The profile holds the privilege of the connection, and it is the only
   * source of it: a command runs with the privilege of the connection, and
   * no command asks for more or for less.
   */
  sudo: z.boolean().refine((sudo): boolean => sudo, {
    error:
      "SSH profiles require sudo: true; see lab-f6m.21 for unprivileged runner paths.",
  }),
  /**
   * Absolute path of the runner on the target.
   *
   * Defaults per privilege: `/usr/local/lib/labbo/runner.py` (root-owned)
   * on a privileged profile, `~/.local/lib/labbo/runner.py` otherwise.
   */
  runnerPath: z.string().min(1).optional(),
});

export type SshProfile = z.infer<typeof SshProfileSchema>;

/** The one SSH target for every worker sharing this Restate instance. */
const SshConfigSchema = SshProfileSchema.omit({ runnerPath: true }).extend({
  /** Stable Restate key of the SSH object, not a caller-selected profile. */
  name: z.string().min(1),
});

export type SshConfig = z.output<typeof SshConfigSchema>;

/** Path of the configuration file shipped with the repository. */
export const DEFAULT_SSH_CONFIG_PATH = fileURLToPath(
  new URL("../../../config/ssh.yaml", import.meta.url),
);

/** Read and validate the one configured SSH target. */
export function loadSshConfig(
  path = process.env.LABBO_SSH_CONFIG ?? DEFAULT_SSH_CONFIG_PATH,
): SshConfig {
  const raw = readFileSync(path, "utf8");
  const parsed = SshConfigSchema.safeParse(yaml.parse(raw));
  if (!parsed.success) {
    throw new Error(
      `invalid SSH configuration at ${path}: ${parsed.error.message}`,
    );
  }
  return parsed.data;
}

let configured: SshConfig | undefined;

/** Load on first remote use; restart the worker after changing the file. */
export function deploymentSshConfig(): SshConfig {
  return (configured ??= loadSshConfig());
}
