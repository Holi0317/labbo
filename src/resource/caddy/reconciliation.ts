import * as restate from "@restatedev/restate-sdk";
import * as z from "zod";
import { removeFile } from "../file/file.model.ts";
import { sshTarget } from "../ssh/ssh.model.ts";
import {
  activateConfig,
  caddyRunning,
  inspectConfig,
  paths,
  renderCandidate,
  resolveBase,
  sameMovedFile,
  withCandidate,
  type Artifact,
  type BoundBase,
} from "./deployment.ts";
import { InventorySchema, type SiteSchema } from "./schema.ts";
import {
  checkServeTransition,
  difference,
  inspectServe,
  installServeUnit,
  publishServe,
  serveMatches,
  services,
  withdrawServe,
} from "./tailscale-serve.ts";

const CURRENT = "ingress/current";
const PENDING = "ingress/pending";

type Site = z.output<typeof SiteSchema>;
interface Entry {
  site: Site;
  /** Unclaimed legacy seed; only an exact site apply can take it over. */
  incarnation: string | null;
}
interface Desired {
  base: BoundBase;
  entries: Entry[];
  ready: boolean;
  incarnation: string;
}
interface Committed extends Desired {
  active: Artifact;
  backup: Artifact | null;
  serveUnit: {
    source: string;
    identity: string;
    links: Array<{ path: string; identity: string; target: string | null }>;
  } | null;
}
interface Pending {
  before: Committed | null;
  priorActive: Artifact | null;
  next: Desired;
  candidate: Artifact | null;
  restoreSource?: Artifact;
}

export interface CaddyDeployStatus {
  digest: string;
  remoteDigest: string;
  changed: boolean;
}

function terminal(message: string): never {
  throw new restate.TerminalError(message);
}

function valid<T extends z.ZodType>(schema: T, input: z.input<T>): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    terminal(z.prettifyError(parsed.error));
  }
  return parsed.data;
}

function inventory(desired: Desired) {
  return valid(InventorySchema, {
    sites: desired.entries.map(({ site }) => site),
  });
}

function sameFile(a: Artifact | null, b: Artifact | null) {
  return a?.identity === b?.identity && a?.digest === b?.digest;
}

function checkBaseTarget(prior: BoundBase, next: BoundBase) {
  if (
    prior.fingerprint !== next.fingerprint ||
    prior.configDirectory !== next.configDirectory ||
    prior.serviceName !== next.serviceName ||
    prior.ssh !== next.ssh
  ) {
    terminal(
      "The Caddy ingress target or artifact paths changed; review the existing deployment",
    );
  }
}

async function restore(ctx: restate.ObjectContext, pending: Pending) {
  const { priorActive, candidate, before, next } = pending;
  const base = before?.base ?? next.base;
  const { exec } = sshTarget(ctx);
  const priorInventory = before ? inventory(before) : { sites: [] };
  const priorServices = services(priorInventory);
  const attemptedServices = services(inventory(next));
  const added = difference(attemptedServices, priorServices);
  if (next.ready && added.size) {
    await withdrawServe(exec, await inspectServe(exec), added);
  }

  const { active, backup } = paths(base);
  let live = await inspectConfig(ctx, active);
  if (
    !sameFile(live, priorActive) &&
    !(pending.restoreSource && sameMovedFile(live, pending.restoreSource))
  ) {
    if (!live || !candidate || !sameMovedFile(live, candidate)) {
      terminal("Cannot identify the active Caddy configuration for rollback");
    }
    if (priorActive) {
      const previous = await inspectConfig(ctx, backup);
      if (previous?.digest !== priorActive.digest) {
        terminal("The Caddy rollback file does not match the last good digest");
      }
      ctx.set(PENDING, { ...pending, restoreSource: previous });
      await exec({ run: { argv: ["mv", "-f", "--", backup, active] } });
      live = await inspectConfig(ctx, active);
      if (!live || !sameMovedFile(live, previous)) {
        terminal("Could not verify the restored Caddy configuration");
      }
    } else {
      const removed = await removeFile(ctx, active, {
        identity: live.identity,
      });
      if (removed.outcome === "blocked") {
        terminal("Could not remove the failed bootstrap candidate");
      }
      live = null;
    }
  }
  if (candidate && live && (await caddyRunning(exec, base))) {
    await exec({
      run: { argv: ["systemctl", "reload", "--", base.serviceName] },
    });
  }
  if (next.ready && before) {
    await publishServe(exec, await inspectServe(exec), priorServices);
    if (!serveMatches(await inspectServe(exec), priorServices, added)) {
      terminal("Could not verify the restored Tailscale advertisements");
    }
  }
  if (before && live) {
    const unit = next.ready
      ? await installServeUnit(ctx, priorServices)
      : undefined;
    const serveUnit = unit?.artifacts && {
      source: unit.artifacts.source,
      identity: unit.artifacts.identity,
      links: before.serveUnit?.links ?? unit.artifacts.links,
    };
    ctx.set(CURRENT, {
      ...before,
      active: live,
      backup: await inspectConfig(ctx, backup),
      serveUnit: serveUnit ?? before.serveUnit,
    });
  }
  ctx.clear(PENDING);
}

async function recover(ctx: restate.ObjectContext) {
  const pending = await ctx.get<Pending>(PENDING);
  if (!pending) {
    return;
  }
  checkBaseTarget(pending.next.base, await resolveBase(ctx, pending.next.base));
  try {
    await restore(ctx, pending);
  } catch {
    terminal(
      "Caddy rollback remains unresolved; verify the active/previous config and local Tailscale Serve state, then rerun AppCaddy",
    );
  }
}

async function reconcile(
  ctx: restate.ObjectContext,
  before: Committed | null,
  next: Desired,
  priorActive: Artifact | null,
): Promise<CaddyDeployStatus> {
  const nextInventory = inventory(next); // All duplicate/alias checks precede activation.
  const candidate = await ctx.run("render-ingress-candidate", () =>
    renderCandidate(next.base, nextInventory),
  );
  const { exec } = sshTarget(ctx);
  const running = await caddyRunning(exec, next.base);
  if (next.ready && !running) {
    terminal("Caddy must be running before reconciling ingress sites");
  }
  const priorServices = services(before ? inventory(before) : { sites: [] });
  const nextServices = services(nextInventory);
  const removed = difference(priorServices, nextServices);
  const serve = next.ready ? await inspectServe(exec) : null;
  if (serve) {
    checkServeTransition(serve, priorServices, nextServices);
  }

  const apply = async (staged: Artifact | null) => {
    const pending: Pending = { before, priorActive, next, candidate: staged };
    ctx.set(PENDING, pending);
    let step = "withdraw removed Tailscale services";
    try {
      if (serve) {
        await withdrawServe(exec, serve, removed);
      }
      step = "activate and verify Caddy candidate";
      const active = staged
        ? await activateConfig(ctx, next.base, staged, priorActive, running)
        : priorActive!;
      let serveUnit = before?.serveUnit ?? null;
      if (serve) {
        step = "publish and verify Tailscale services";
        await publishServe(exec, serve, nextServices);
        if (!serveMatches(await inspectServe(exec), nextServices, removed)) {
          terminal("Tailscale services did not converge");
        }
        step = "install the shared Tailscale Serve unit";
        const unit = await installServeUnit(ctx, nextServices);
        if (!unit.artifacts) {
          terminal("The Tailscale Serve unit source was not verified");
        }
        const { source, identity, links } = unit.artifacts;
        const allLinks = new Map(
          serveUnit?.links.map((link) => [link.path, link]),
        );
        for (const link of links) {
          allLinks.set(link.path, link);
        }
        serveUnit = { source, identity, links: [...allLinks.values()] };
        if (!serveMatches(await inspectServe(exec), nextServices, removed)) {
          terminal(
            "Tailscale services changed while installing the shared unit",
          );
        }
      }
      const backup = await inspectConfig(ctx, paths(next.base).backup);
      const serveChanged =
        serve !== null && !serveMatches(serve, nextServices, removed);
      ctx.set(CURRENT, {
        ...next,
        active,
        backup,
        serveUnit,
      } satisfies Committed);
      ctx.clear(PENDING);
      return {
        digest: candidate.digest,
        remoteDigest: active.digest,
        changed: staged !== null || serveChanged,
      };
    } catch {
      try {
        await restore(ctx, pending);
      } catch {
        terminal(
          `Caddy ingress could not ${step}; rollback is unresolved, rerun AppCaddy to recover`,
        );
      }
      terminal(
        `Caddy ingress could not ${step}; restored the last good configuration`,
      );
    }
  };
  return candidate.digest === priorActive?.digest
    ? await apply(null)
    : await withCandidate(ctx, next.base, candidate, apply);
}

async function inspectActive(ctx: restate.ObjectContext, current: Committed) {
  checkBaseTarget(current.base, await resolveBase(ctx, current.base));
  return await inspectConfig(ctx, paths(current.base).active);
}

export {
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
};
export type { Committed, Pending, Site };
