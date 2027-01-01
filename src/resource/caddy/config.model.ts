import * as z from "zod";
import { defineModel } from "../../runtime/model.ts";
import { resolveBase } from "./deployment.ts";
import { caddyIngress, INGRESS_KEY } from "./ingress.model.ts";
import { terminal, type CaddyDeployStatus } from "./reconciliation.ts";
import {
  CaddyConfigSpecSchema,
  IncarnationSchema,
  MigrationArgsSchema,
} from "./schema.ts";

export type CaddyConfigSpecInput = z.input<typeof CaddyConfigSpecSchema>;

/** The base claim is protected; site retirement never retires shared artifacts. */
export const caddyConfig = defineModel({
  name: "CaddyConfig",
  keySchema: z.string(),
  spec: CaddyConfigSpecSchema,
  resolveSpec: resolveBase,
  snapshotSpec: ({ fingerprint: _fingerprint, ssh: _ssh, ...spec }) => spec,
  snapshotError: () =>
    "Caddy base reconciliation failed; inspect the aggregate invocation",
  apply: {
    args: MigrationArgsSchema,
    handler: async ({
      ctx,
      key,
      spec: { fingerprint: _fingerprint, ssh: _ssh, ...spec },
      args,
    }): Promise<CaddyDeployStatus> => {
      if (key !== INGRESS_KEY) {
        terminal(`Use CaddyConfig/${INGRESS_KEY} for shared ingress`);
      }
      return await ctx
        .objectClient(caddyIngress, INGRESS_KEY)
        .apply({ spec, migrate: args.migrate });
    },
  },
  refresh: {
    handler: async ({ ctx, key, spec }) => {
      if (key !== INGRESS_KEY) {
        terminal(`Use CaddyConfig/${INGRESS_KEY} for shared ingress`);
      }
      const observed = await ctx
        .objectClient(caddyIngress, INGRESS_KEY)
        .inspectBase();
      return {
        converged:
          observed?.stable === true &&
          observed.fingerprint === spec.fingerprint &&
          observed.configDirectory === spec.configDirectory &&
          observed.serviceName === spec.serviceName,
        observed,
      };
    },
  },
  ownership: {
    target: ({ fingerprint }) => fingerprint,
    protect: () => true,
    destroySpec: z.strictObject({ incarnation: IncarnationSchema }),
    check: async ({ ctx, destroySpec }) => {
      const current = await ctx
        .objectClient(caddyIngress, INGRESS_KEY)
        .inspectBase();
      if (current?.incarnation !== destroySpec.incarnation) {
        terminal("Caddy base incarnation changed");
      }
    },
    bind: ({ refreshed }) =>
      refreshed.observed
        ? {
            kind: "owned",
            destroySpec: { incarnation: refreshed.observed.incarnation },
          }
        : { kind: "unknown" },
  },
});
