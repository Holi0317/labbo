import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";
import { defineModel, modelErrorMessage } from "../../runtime/model.ts";
import { SshProfileNameSchema } from "../ssh/profiles.ts";
import { sshTarget, type SshTarget } from "../ssh/service.ts";
import { configuredSshProfile } from "../ssh/target.ts";

/**
 * Ensure a set of deb packages is installed on one host. The object key
 * identifies the package set (convention: host name and domain).
 *
 * The missing-package probe is the same check `apply` acts on, so a
 * converged apply installs nothing and runs no apt command at all.
 */

/** A Debian package name accepted by this model. */
const PackageNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(
    /^[a-z0-9][a-z0-9.+_-]*$/i,
    "Package names contain only letters, digits, dots, plus, hyphens, and underscores",
  );

/** Desired packages on an SSH target. */
export const AptPackagesSpecSchema = z.strictObject({
  /** Name of the SSH connection profile. */
  ssh: SshProfileNameSchema.optional(),
  /** Deb packages that must be installed. */
  packages: z.array(PackageNameSchema).min(1).max(100),
});

export type AptPackagesSpec = z.input<typeof AptPackagesSpecSchema>;

export interface AptPackagesRefreshResult {
  converged: boolean;
  observed: {
    /** Packages of the spec that are not installed on the host. */
    missing: string[];
  };
}

export interface AptPackagesApplyResult {
  changed: boolean;
  /** Packages this apply installed (empty when already converged). */
  installed: string[];
}

export interface AptPackagesResource {
  key: string;
  spec: AptPackagesSpec;
}

// Package names travel in the environment, not in shell source.
const probeMissing = `for p in $PACKAGES; do
  if ! dpkg-query -W -f='\${Status}' "$p" 2>/dev/null | grep -q 'ok installed'; then
    echo "$p"
  fi
done`;

// Different resource keys on the same host share this lock. Recheck after
// acquiring it so the result only includes packages this invocation installed.
const installMissing = `exec 9>/run/labbo-apt.lock
flock -x 9
missing=$(
${probeMissing}
)
if [[ -n $missing ]]; then
  mapfile -t packages <<< "$missing"
  apt-get install -y -- "\${packages[@]}" >&2
  printf '%s\\n' "$missing"
fi`;

function packageNames(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function missingPackages(
  target: SshTarget,
  packages: string[],
): Promise<string[]> {
  const result = await target.exec({
    run: { script: probeMissing },
    env: { PACKAGES: packages.join(" ") },
    timeoutSec: 60,
  });
  return packageNames(result.stdout);
}

export const aptPackages = defineModel({
  name: "AptPackages",
  keySchema: z.string(),
  spec: AptPackagesSpecSchema,
  resolveSpec: async (ctx, spec) => {
    const { ssh, hostKeyFingerprint } = await ctx.run(
      "resolve-apt-target",
      () => {
        try {
          const { ssh, profile } = configuredSshProfile(spec.ssh);
          return { ssh, hostKeyFingerprint: profile.hostKeyFingerprint };
        } catch (error) {
          throw new TerminalError(modelErrorMessage(error));
        }
      },
    );
    return { ...spec, ssh, hostKeyFingerprint };
  },
  ownership: {
    target: (spec) => `ssh:${spec.hostKeyFingerprint}`,
    destroySpec: z.never(),
    bind: () => ({ kind: "external" }),
  },
  snapshotSpec: ({ ssh, packages }) => ({ ssh, packages }),
  snapshotError: (error) => modelErrorMessage(error),

  refresh: {
    handler: async ({ ctx, spec }): Promise<AptPackagesRefreshResult> => {
      const target = sshTarget(ctx, spec.ssh);
      const missing = await missingPackages(target, spec.packages);
      return { converged: missing.length === 0, observed: { missing } };
    },
  },

  apply: {
    handler: async ({ ctx, spec }): Promise<AptPackagesApplyResult> => {
      const target = sshTarget(ctx, spec.ssh);
      const missing = await missingPackages(target, spec.packages);
      if (missing.length === 0) {
        return { changed: false, installed: [] };
      }
      const result = await target.exec({
        run: { script: installMissing },
        env: {
          PACKAGES: missing.join(" "),
          DEBIAN_FRONTEND: "noninteractive",
        },
        timeoutSec: 600,
      });
      const installed = packageNames(result.stdout);
      return { changed: installed.length > 0, installed };
    },
  },
});
