import * as restate from "@restatedev/restate-sdk";
import * as z from "zod";
import type { DestroyResult } from "../../runtime/ownership.ts";
import { sshTarget } from "../ssh/ssh.model.ts";
import {
  caddyRunning,
  inspectConfig,
  paths,
  renderCandidate,
  resolveBase,
} from "./deployment.ts";
import {
  checkBaseTarget,
  CURRENT,
  inspectActive,
  inventory,
  PENDING,
  reconcile,
  recover,
  sameFile,
  terminal,
  valid,
  type Committed,
  type Pending,
  type Site,
} from "./reconciliation.ts";
import {
  CaddyConfigSpecSchema,
  IdentifierSchema,
  IncarnationSchema,
  MigrationArgsSchema,
  SiteSchema,
} from "./schema.ts";
import { inspectServe, serveMatches, services } from "./tailscale-serve.ts";

export const INGRESS_KEY = "ingress";

/** Input for applying the shared ingress configuration and any legacy seed. */
const BaseInputSchema = MigrationArgsSchema.extend({
  spec: CaddyConfigSpecSchema,
});
/** Site definition paired with the incarnation claiming it. */
const SiteInputSchema = z.strictObject({
  site: SiteSchema,
  incarnation: IncarnationSchema,
});
/** Site name and incarnation required to remove a claimed entry. */
const RemovalInputSchema = z.strictObject({
  name: IdentifierSchema,
  incarnation: IncarnationSchema,
});

function singleton(ctx: restate.ObjectSharedContext) {
  if (ctx.key !== INGRESS_KEY) {
    terminal(`Use the ${INGRESS_KEY} key for shared Caddy ingress`);
  }
}

function matchesSite(left: Site, right: Site) {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function ready(ctx: restate.ObjectSharedContext) {
  singleton(ctx);
  const current = await ctx.get<Committed>(CURRENT);
  if (await ctx.get<Pending>(PENDING)) {
    terminal(
      "Caddy ingress rollback is unresolved; rerun AppCaddy to recover the last good configuration",
    );
  }
  if (!current?.ready) {
    terminal("Apply AppCaddy successfully before declaring a Caddy site");
  }
  return current;
}

/** Sole writer for Caddy JSON and the shared Serve unit. No aggregate destroy. */
export const caddyIngress = restate.object({
  name: "CaddyIngress",
  options: { ingressPrivate: true },
  handlers: {
    apply: async (
      ctx: restate.ObjectContext,
      input: z.input<typeof BaseInputSchema>,
    ) => {
      singleton(ctx);
      const { spec, migrate } = valid(BaseInputSchema, input);
      const base = await resolveBase(ctx, spec);
      await recover(ctx);
      const current = await ctx.get<Committed>(CURRENT);
      if (current) {
        checkBaseTarget(current.base, base);
      }
      if (current && migrate) {
        terminal(
          "Caddy ingress is already initialized; apply AppCaddy without migration",
        );
      }
      const active = await inspectConfig(ctx, paths(base).active);
      if (current && active?.digest !== current.active.digest) {
        terminal(
          "Active Caddy configuration differs from the last good digest; review it before applying",
        );
      }
      let entries = current?.entries ?? [];
      if (!current && active) {
        if (!migrate) {
          terminal(
            "Existing Caddy configuration found; run the explicit AppCaddy ingress migration first",
          );
        }
        const rendered = await ctx.run("render-legacy-ingress", () =>
          renderCandidate(base, migrate),
        );
        if (rendered.digest !== active.digest) {
          terminal(
            "Existing Caddy configuration does not match the explicit migration inventory",
          );
        }
        if (
          !serveMatches(
            await inspectServe(sshTarget(ctx).exec),
            services(migrate),
          )
        ) {
          terminal(
            "Existing Tailscale advertisements do not match the explicit migration inventory",
          );
        }
        entries = migrate.sites.map((site) => ({ site, incarnation: null }));
      } else if (migrate) {
        terminal("No existing Caddy configuration was found to migrate");
      }
      const running = await caddyRunning(sshTarget(ctx).exec, base);
      return await reconcile(
        ctx,
        current,
        {
          base,
          entries,
          ready: current?.ready === true && running,
          incarnation: current?.incarnation ?? ctx.rand.uuidv4(),
        },
        active,
      );
    },
    finish: async (ctx: restate.ObjectContext) => {
      singleton(ctx);
      await recover(ctx);
      const current = await ctx.get<Committed>(CURRENT);
      if (!current) {
        terminal("Apply the Caddy base before enabling ingress sites");
      }
      const active = await inspectActive(ctx, current);
      if (!sameFile(active, current.active)) {
        terminal("Active Caddy configuration incarnation changed");
      }
      return await reconcile(ctx, current, { ...current, ready: true }, active);
    },
    requireReady: restate.handlers.object.shared(
      async (ctx: restate.ObjectSharedContext) => {
        await ready(ctx);
      },
    ),
    inspectBase: restate.handlers.object.shared(
      async (ctx: restate.ObjectSharedContext) => {
        singleton(ctx);
        const current = await ctx.get<Committed>(CURRENT);
        return current
          ? {
              incarnation: current.incarnation,
              fingerprint: current.base.fingerprint,
              configDirectory: current.base.configDirectory,
              serviceName: current.base.serviceName,
              digest: current.active.digest,
              stable: !(await ctx.get<Pending>(PENDING)),
            }
          : null;
      },
    ),
    observeSite: async (
      ctx: restate.ObjectContext,
      input: z.input<typeof SiteInputSchema>,
    ) => {
      singleton(ctx);
      const { site, incarnation } = valid(SiteInputSchema, input);
      const current = await ctx.get<Committed>(CURRENT);
      if (!current?.ready || (await ctx.get<Pending>(PENDING))) {
        return false;
      }
      if (
        !current.entries.some(
          (entry) =>
            entry.incarnation === incarnation && matchesSite(entry.site, site),
        )
      ) {
        return false;
      }
      if (!sameFile(await inspectActive(ctx, current), current.active)) {
        return false;
      }
      const { exec } = sshTarget(ctx);
      return (
        (await caddyRunning(exec, current.base)) &&
        serveMatches(await inspectServe(exec), services(inventory(current)))
      );
    },
    upsertSite: async (
      ctx: restate.ObjectContext,
      input: z.input<typeof SiteInputSchema>,
    ) => {
      const { site, incarnation } = valid(SiteInputSchema, input);
      const current = await ready(ctx);
      const prior = current.entries.find(
        (entry) => entry.site.name === site.name,
      );
      if (
        prior &&
        prior.incarnation !== incarnation &&
        (prior.incarnation !== null || !matchesSite(prior.site, site))
      ) {
        terminal(
          `Site ${site.name} belongs to a different declaration or does not match its legacy seed`,
        );
      }
      const entries = [
        ...current.entries.filter((entry) => entry !== prior),
        { site, incarnation },
      ];
      inventory({ ...current, entries });
      const active = await inspectActive(ctx, current);
      if (!sameFile(active, current.active)) {
        terminal(
          "Active Caddy configuration incarnation changed; reconcile the base before applying a site",
        );
      }
      const deployment = await reconcile(
        ctx,
        current,
        { ...current, entries },
        active,
      );
      return {
        ...deployment,
        changed:
          deployment.changed ||
          !prior ||
          prior.incarnation !== incarnation ||
          !matchesSite(prior.site, site),
      };
    },
    removeSite: async (
      ctx: restate.ObjectContext,
      input: z.input<typeof RemovalInputSchema>,
    ): Promise<DestroyResult> => {
      const { name, incarnation } = valid(RemovalInputSchema, input);
      singleton(ctx);
      const current = await ctx.get<Committed>(CURRENT);
      if (!current?.ready || (await ctx.get<Pending>(PENDING))) {
        return {
          outcome: "blocked",
          reason:
            "Caddy ingress is not ready; reconcile AppCaddy before retirement",
        };
      }
      const prior = current.entries.find((entry) => entry.site.name === name);
      const receipt = `ingress/retired/${name}/${incarnation}`;
      if (!prior && (await ctx.get<boolean>(receipt))) {
        return { outcome: "alreadyAbsent" };
      }
      if (prior?.incarnation !== incarnation) {
        return {
          outcome: "blocked",
          reason: "Caddy site incarnation could not be verified",
        };
      }
      const active = await inspectActive(ctx, current);
      if (!sameFile(active, current.active)) {
        return {
          outcome: "blocked",
          reason:
            "Active Caddy configuration incarnation changed; reconcile AppCaddy before retirement",
        };
      }
      await reconcile(
        ctx,
        current,
        {
          ...current,
          entries: current.entries.filter((entry) => entry !== prior),
        },
        active,
      );
      ctx.set(receipt, true);
      return { outcome: "removed" };
    },
  },
});
