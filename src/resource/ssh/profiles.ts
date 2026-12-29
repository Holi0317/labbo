import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as yaml from "yaml";
import * as z from "zod";
import * as zu from "../../zod-utils/index.ts";

/**
 * Registry of the configured SSH connection profiles.
 *
 * The profiles are deployment configuration, not code: they live in
 * `config/ssh.yaml` and are validated when they are loaded. The `Ssh` model
 * owns the registry; resource models reference a profile by name.
 */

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
   * Defaults per privilege: `/usr/local/lib/offswamp/runner.py` (root-owned)
   * on a privileged profile, `~/.local/lib/offswamp/runner.py` otherwise.
   */
  runnerPath: z.string().min(1).optional(),
});

export type SshProfile = z.infer<typeof SshProfileSchema>;

/** Registry name of a configured SSH connection profile. */
export const SshProfileNameSchema = z.string().min(1);

/** One named connection profile in the configuration file. */
const SshProfileEntrySchema = SshProfileSchema.extend({
  name: SshProfileNameSchema,
});

/** Shape of the SSH configuration file. */
export const SshConfigSchema = z.strictObject({
  /** Profile used by models that do not name one. */
  defaultProfile: SshProfileNameSchema,
  profiles: z.array(SshProfileEntrySchema).min(1),
});

export type SshConfigOutput = z.infer<typeof SshConfigSchema>;

/** Configuration as written by a caller: the profile fields may be omitted. */
export type SshConfigInput = z.input<typeof SshConfigSchema>;

/** Lookup of the configured connection profiles. */
export interface SshProfileRegistry {
  /** Name of the profile used when a model does not name one. */
  defaultName(): string;
  /** Resolve a profile by name, or the default profile when the name is absent. */
  resolve(name?: string): SshProfile;
  /** Names of the configured profiles. */
  names(): string[];
}

/** Path of the configuration file shipped with the repository. */
export const DEFAULT_SSH_CONFIG_PATH = fileURLToPath(
  new URL("../../../config/ssh.yaml", import.meta.url),
);

/** Build a registry from a configuration; the profiles are validated here. */
export function createSshProfileRegistry(
  config: SshConfigInput,
): SshProfileRegistry {
  const parsed = SshConfigSchema.parse(config);
  const profiles: Record<string, SshProfile> = {};
  for (const entry of parsed.profiles) {
    if (profiles[entry.name] !== undefined) {
      throw new Error(`duplicate SSH profile: ${entry.name}`);
    }
    profiles[entry.name] = {
      host: entry.host,
      port: entry.port,
      user: entry.user,
      hostKeyFingerprint: entry.hostKeyFingerprint,
      connectTimeoutSec: entry.connectTimeoutSec,
      sudo: entry.sudo,
    };
  }
  if (profiles[parsed.defaultProfile] === undefined) {
    throw new Error(
      `default SSH profile '${parsed.defaultProfile}' is not configured`,
    );
  }
  return {
    defaultName: () => parsed.defaultProfile,
    names: () => Object.keys(profiles),
    resolve: (name) => {
      const key = name ?? parsed.defaultProfile;
      const profile = profiles[key];
      if (profile === undefined) {
        throw new Error(
          `unknown SSH profile '${key}'; configured profiles: ${Object.keys(profiles).join(", ")}`,
        );
      }
      return profile;
    },
  };
}

/** Read and validate the configuration file. */
export function loadSshConfig(
  path: string = DEFAULT_SSH_CONFIG_PATH,
): SshConfigOutput {
  const raw = readFileSync(path, "utf8");
  const parsed = SshConfigSchema.safeParse(yaml.parse(raw));
  if (!parsed.success) {
    throw new Error(
      `invalid SSH configuration at ${path}: ${parsed.error.message}`,
    );
  }
  return parsed.data;
}

/** Load the configuration file and build its registry. */
export function loadSshProfileRegistry(
  path: string = DEFAULT_SSH_CONFIG_PATH,
): SshProfileRegistry {
  return createSshProfileRegistry(loadSshConfig(path));
}

/**
 * A registry that loads its configuration on first use.
 *
 * The worker starts without reading the configuration; the first remote
 * command loads it. A missing or invalid file then fails that command with a
 * clear error instead of crashing the worker at boot.
 */
export function createLazySshProfileRegistry(
  path?: string,
): SshProfileRegistry {
  let loaded: SshProfileRegistry | undefined;
  const load = (): SshProfileRegistry => {
    loaded ??= loadSshProfileRegistry(
      path ?? process.env.LAB_SSH_CONFIG ?? DEFAULT_SSH_CONFIG_PATH,
    );
    return loaded;
  };
  return {
    defaultName: () => load().defaultName(),
    names: () => load().names(),
    resolve: (name) => load().resolve(name),
  };
}

/**
 * The registry of this deployment.
 *
 * `LAB_SSH_CONFIG` points it at another configuration file.
 */
export const sshProfileRegistry: SshProfileRegistry =
  createLazySshProfileRegistry();
