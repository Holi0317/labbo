import type * as restate from "@restatedev/restate-sdk";
import * as z from "zod";
import { file } from "../file/service.ts";
import { sshTarget, type SshTarget } from "../ssh/service.ts";
import { readLinks, wantedLinks } from "./enablement.ts";
import type { ResolvedUnit } from "./layout.ts";
import { parseSystemctlShow } from "./properties.ts";
import type { SystemdUnitSpec } from "./unit.ts";

type UnitExec = SshTarget["exec"];

export interface UnitRefreshResult {
  converged: boolean;
  observed: {
    /** Whether the declared source exists, or the unit is known to systemd if omitted. */
    present: boolean;
    /** False when content is omitted; in that case it doesn't affect convergence. */
    contentMatch: boolean;
    sourceIdentity: string | null;
    /** Null if systemd reports the unit missing, not if inspection failed. */
    serviceState: {
      load: string | null;
      active: string | null;
      enabled: string | null;
    } | null;
    fragment: string | null;
  };
}

/** Properties needed to distinguish an absent unit from a failed probe. */
const UnitProperties = z.object({
  Id: z.string().optional(),
  LoadState: z.string().min(1),
  ActiveState: z.string().min(1),
  UnitFileState: z.string().optional(),
  FragmentPath: z.string().optional(),
});

export async function showUnit(exec: UnitExec, service: string) {
  const result = await exec({
    run: {
      argv: [
        "systemctl",
        "show",
        "--property=Id,LoadState,ActiveState,UnitFileState,FragmentPath",
        "--",
        service,
      ],
    },
    okExitCodes: [0, 1, 4],
    timeoutSec: 60,
  });
  const status = parseSystemctlShow(result.stdout, UnitProperties);
  if (status.success) {
    const {
      Id: id,
      LoadState: load,
      ActiveState: active,
      UnitFileState: enabled,
      FragmentPath: path,
    } = status.data;
    const fragment = path || null;
    if (load === "not-found" && active === "inactive" && fragment === null) {
      return null;
    }
    if (result.exitCode === 0 && id && path !== undefined) {
      return { id, load, active, enabled: enabled || null, fragment };
    }
  }
  throw new Error(`could not confirm systemd state for ${service}`);
}

export function fileSpec(
  spec: SystemdUnitSpec & { ssh: string },
  content: string,
) {
  return {
    ssh: spec.ssh,
    content,
    secretReferences: spec.secretReferences,
    mode: "0644",
    owner: "0",
    group: "0",
  };
}

export async function observeUnit(
  ctx: restate.ObjectContext,
  layout: ResolvedUnit,
  spec: SystemdUnitSpec & { ssh: string },
): Promise<UnitRefreshResult> {
  const { exec } = sshTarget(ctx, spec.ssh);
  const source =
    spec.content === undefined
      ? undefined
      : await ctx
          .objectClient(file, layout.source)
          .refresh({ spec: fileSpec(spec, spec.content) });
  const running = await showUnit(exec, layout.service);
  let enablementMatch = true;
  if (spec.enabled !== undefined) {
    if (layout.kind === "quadlet") {
      const links = await readLinks(exec, layout);
      enablementMatch = wantedLinks(layout, spec.content).every((path) => {
        const link = links.find((item) => item.path === path);
        return spec.enabled
          ? link?.target === layout.fragment
          : link === undefined;
      });
    } else {
      const enabled =
        running?.enabled === "enabled" ||
        running?.enabled === "enabled-runtime";
      enablementMatch = enabled === spec.enabled;
    }
  }
  const sourceIdentity = source?.observed.identity ?? null;
  const contentMatch = source?.converged ?? false;
  return {
    converged:
      (source === undefined || contentMatch) &&
      enablementMatch &&
      (spec.state === undefined ||
        (spec.state === "running"
          ? running?.active === "active"
          : running === null || running.active === "inactive")),
    observed: {
      present:
        source === undefined ? running !== null : sourceIdentity !== null,
      contentMatch,
      sourceIdentity,
      fragment: running?.fragment ?? null,
      serviceState:
        running === null
          ? null
          : {
              load: running.load,
              active: running.active,
              enabled: running.enabled,
            },
    },
  };
}
