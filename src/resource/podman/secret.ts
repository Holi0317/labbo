import { readFileSync } from "node:fs";
import { TerminalError, type ObjectContext } from "@restatedev/restate-sdk";
import * as z from "zod";
import { defineModel, modelErrorMessage } from "../../runtime/model.ts";
import type { DestroyResult } from "../../runtime/ownership.ts";
import { verifySecretRef } from "../../secrets/restate.ts";
import { SecretRefSchema } from "../../secrets/store.ts";
import {
  parseUnblockedResult,
  RemoteRemovalResultSchema,
} from "../remote-result.ts";
import { SshProfileNameSchema } from "../ssh/profiles.ts";
import { sshTarget } from "../ssh/service.ts";
import type { SshStepInput } from "../ssh/step.ts";
import { resolveSshPin } from "../ssh/target.ts";

/**
 * Manage a Podman secret, keyed by its name on the remote host.
 *
 * The lookup lives inside the SSH activity that consumes the value. Only
 * the Podman secret ID, never the resolved value, is returned.
 */

const SECRET_OPERATION = readFileSync(
  new URL("./destroy-secret.py", import.meta.url),
  "utf8",
);

/** Identifier of a Podman secret incarnation. */
const SecretIdSchema = z.string().regex(/^[0-9a-f]{25}$/);
/** Remote user ID and Podman storage path identifying the secret store. */
const StoreSchema = z.string().regex(/^\d+:\/[^\r\n]*$/);
/** Persisted target tuple: SSH host fingerprint and Podman store identity. */
const TargetSchema = z.tuple([z.string().min(1), StoreSchema]);
/** Profile and secret ID needed to remove the bound incarnation. */
const BindingSchema = z.strictObject({
  ssh: SshProfileNameSchema,
  secretId: SecretIdSchema,
});
/** Store identity and the matching secret ID, if present. */
const ProbeSchema = z.strictObject({
  store: StoreSchema,
  secretId: SecretIdSchema.nullable(),
});
/** ID and creation status returned by the apply operation. */
const AppliedSchema = z.strictObject({
  secretId: SecretIdSchema,
  created: z.boolean(),
});

function operation(
  key: string,
  action: "probe" | "apply" | "destroy",
  binding?: z.output<typeof ProbeSchema>,
): SshStepInput {
  return {
    run: { script: SECRET_OPERATION, shell: "python" },
    env: {
      PODMAN_SECRET_NAME: key,
      PODMAN_SECRET_ACTION: action,
      ...(binding && {
        PODMAN_SECRET_STORE: binding.store,
        PODMAN_SECRET_ID: binding.secretId ?? "",
      }),
    },
    okExitCodes: [0, 1],
    timeoutSec: 120,
  };
}

async function probe(ctx: ObjectContext, key: string, ssh: string) {
  const result = await sshTarget(ctx, ssh).exec(operation(key, "probe"));
  if (result.exitCode !== 0) {
    throw new Error(`Podman secret probe failed: ${result.stderr.trim()}`);
  }
  return parseUnblockedResult(ProbeSchema, result.stdout);
}

async function remove(
  ctx: ObjectContext,
  key: string,
  ssh: string,
  binding: z.output<typeof ProbeSchema>,
): Promise<DestroyResult> {
  const result = await sshTarget(ctx, ssh).exec(
    operation(key, "destroy", binding),
  );
  if (result.exitCode !== 0) {
    throw new Error(`Podman secret removal failed: ${result.stderr.trim()}`);
  }
  return RemoteRemovalResultSchema.parse(JSON.parse(result.stdout));
}

/** Desired Podman secret sourced from a logical secret reference. */
export const PodmanSecretSpecSchema = z.strictObject({
  secretRef: SecretRefSchema,
  /** Name of the SSH connection profile. */
  ssh: SshProfileNameSchema.optional(),
  // The value is recoverable from the secret store.
  preventDestroy: z.boolean().default(false),
});

export type PodmanSecretSpecInput = z.input<typeof PodmanSecretSpecSchema>;

export interface PodmanSecretRefreshResult {
  converged: boolean;
  observed: { exists: boolean; secretId: string | null; note: string };
}

export interface PodmanSecretApplyResult {
  secretId: string;
  created: boolean;
}

export interface PodmanSecretResource {
  key: string;
  spec: PodmanSecretSpecInput;
}

export const podmanSecret = defineModel({
  name: "PodmanSecret",
  keySchema: z.string(),
  spec: PodmanSecretSpecSchema,
  resolveSpec: async (ctx, spec, key) => {
    const target = await resolveSshPin(
      ctx,
      "resolve-podman-secret-host",
      spec.ssh,
    );
    return {
      ...spec,
      ...target,
      before: await probe(ctx, key, target.ssh),
    };
  },
  // Only the logical reference is stored; its resolved value never is.
  snapshotSpec: ({ secretRef, ssh, preventDestroy }) => ({
    secretRef,
    ssh,
    preventDestroy,
  }),
  snapshotError: (error, spec) => modelErrorMessage(error, [spec.secretRef]),

  refresh: {
    handler: async ({ ctx, key, spec }): Promise<PodmanSecretRefreshResult> => {
      await verifySecretRef(ctx, spec.secretRef);
      const observed = await probe(ctx, key, spec.ssh);
      if (observed.store !== spec.before.store) {
        throw new TerminalError("Podman secret store changed during refresh");
      }
      const exists = observed.secretId !== null;
      return {
        converged: exists,
        observed: {
          exists,
          secretId: observed.secretId,
          note: "content on the host is not compared",
        },
      };
    },
  },

  apply: {
    handler: async ({ ctx, key, spec }): Promise<PodmanSecretApplyResult> => {
      // Resolve and pipe inside the SSH activity. The remote script never
      // projects stdin or raw Podman output.
      const result = await sshTarget(ctx, spec.ssh).pipeExec({
        ...operation(key, "apply", spec.before),
        stdin: { secretRef: spec.secretRef, stripNewlines: true },
      });
      if (result.exitCode !== 0) {
        throw new Error("Podman secret creation could not be confirmed");
      }
      return parseUnblockedResult(AppliedSchema, result.stdout);
    },
  },

  ownership: {
    target: (spec) => JSON.stringify([spec.fingerprint, spec.before.store]),
    destroySpec: BindingSchema,
    protect: (spec) => spec.preventDestroy,
    check: ({ spec, destroySpec }) => {
      if (
        spec.before.secretId !== null &&
        spec.before.secretId !== destroySpec.secretId
      ) {
        throw new TerminalError("Podman secret incarnation changed");
      }
    },
    bind: ({ spec, applied, refreshed, previous }) =>
      applied.secretId === refreshed.observed.secretId &&
      (applied.created || previous.kind === "owned")
        ? {
            kind: "owned",
            destroySpec: { ssh: spec.ssh, secretId: applied.secretId },
          }
        : { kind: "unknown" },
    destroy: ({ ctx, key, target, spec }) => {
      const [, store] = TargetSchema.parse(JSON.parse(target));
      return remove(ctx, key, spec.ssh, {
        store,
        secretId: spec.secretId,
      });
    },
  },

  destroy: {
    handler: async ({ ctx, key, spec }): Promise<{ destroyed: boolean }> => {
      const result = await remove(ctx, key, spec.ssh, spec.before);
      if (result.outcome === "blocked") {
        throw new TerminalError(
          `cannot destroy Podman secret ${key}: ${result.reason}`,
        );
      }
      return { destroyed: true };
    },
  },
  validateDestroy: ({ key, spec }) => {
    if (spec.preventDestroy) {
      throw new TerminalError(`destroy prevented for ${key}`);
    }
  },
});
