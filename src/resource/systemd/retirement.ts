import type * as restate from "@restatedev/restate-sdk";
import * as z from "zod";
import type { DestroyResult } from "../../runtime/ownership.ts";
import {
  FileIdentitySchema,
  identifyFile,
  removeFile,
} from "../file/service.ts";
import { SshProfileNameSchema } from "../ssh/profiles.ts";
import { sshTarget } from "../ssh/service.ts";
import {
  LinkSchema,
  matchesLinks,
  readLinks,
  unitLinks,
} from "./enablement.ts";
import { LayoutSchema, resolveUnit, type ResolvedUnit } from "./layout.ts";
import {
  NetworkNameSchema,
  NetworkProofSchema,
  networkOperation,
  requireNetworkCheck,
} from "./network.ts";
import { showUnit } from "./observation.ts";

/** Artifacts bound for retirement, without unit contents or secret references. */
export const UnitDestroySpecSchema = LayoutSchema.extend({
  ssh: SshProfileNameSchema,
  identity: FileIdentitySchema,
  links: z.array(LinkSchema),
  network: NetworkProofSchema.optional(),
});
export type UnitArtifacts = z.output<typeof UnitDestroySpecSchema>;

export function unsupportedRetirement(
  unit: ResolvedUnit,
  managed = false,
): string | undefined {
  if (unit.kind === "quadlet") {
    if (unit.type === "network") {
      if (!managed) {
        return "Quadlet network retirement requires an owned runtime binding";
      }
      if (!NetworkNameSchema.validate(unit.name)) {
        return "this Quadlet network source mapping is unsupported";
      }
    } else if (unit.type !== "container") {
      return "this Quadlet kind has no verified retirement contract";
    }
  }
  if (unit.customMapping) {
    return "custom unit mappings have no verified retirement contract";
  }
}

export async function retireUnit(
  ctx: restate.ObjectContext,
  target: { ssh: string },
  artifacts: Omit<UnitArtifacts, "ssh" | "identity"> & {
    identity: string | null;
  },
): Promise<DestroyResult> {
  const { source, fragment, service, identity, links, network } = artifacts;
  const unit = resolveUnit(ctx.key, service);
  const reason = unsupportedRetirement(unit, true);
  if (reason) {
    return { outcome: "blocked", reason };
  }
  if (unit.type === "network" && network === undefined) {
    return {
      outcome: "blocked",
      reason: "no verified Podman network incarnation was bound",
    };
  }
  const current = await identifyFile(ctx, source, target);
  if (current !== null && current !== identity) {
    return { outcome: "blocked", reason: "unit source incarnation changed" };
  }
  const { exec } = sshTarget(ctx, target.ssh);
  const running = await showUnit(exec, service);
  if (running && (running.id !== service || running.fragment !== fragment)) {
    return {
      outcome: "blocked",
      reason: "systemd is using a different unit fragment",
    };
  }
  const liveLinks = await readLinks(exec, artifacts);
  if (!matchesLinks(liveLinks, links, fragment)) {
    return {
      outcome: "blocked",
      reason: "unit has an unowned or changed enablement link",
    };
  }
  let removedNetwork = false;
  if (network) {
    const checked = await networkOperation(
      exec,
      "retire",
      artifacts,
      identity,
      network,
      liveLinks,
    );
    if ("blocked" in checked) {
      return { outcome: "blocked", reason: checked.blocked };
    }
    if (!("outcome" in checked)) {
      throw new Error("could not verify network retirement");
    }
    removedNetwork = checked.outcome === "removed";
  }
  if (current === null && running === null && liveLinks.length === 0) {
    return { outcome: removedNetwork ? "removed" : "alreadyAbsent" };
  }

  if (running && !network) {
    await exec({
      run: { argv: ["systemctl", "stop", "--", service] },
      timeoutSec: 600,
    });
    const stopped = await showUnit(exec, service);
    if (
      stopped &&
      (stopped.id !== service ||
        stopped.fragment !== fragment ||
        stopped.active !== "inactive")
    ) {
      throw new Error(`could not verify that ${service} stopped`);
    }
  }

  // Disable exactly the links this unit owns. systemctl disable may remove
  // additional links or follow Also= into a different service.
  const disabled = await unitLinks(exec, artifacts, links);
  if ("blocked" in disabled) {
    if (removedNetwork) {
      throw new Error(`Podman network removed, but ${disabled.blocked}`);
    }
    return { outcome: "blocked", reason: disabled.blocked };
  }
  if (disabled.links.length !== 0) {
    throw new Error(`could not verify that ${service} was disabled`);
  }
  if (identity !== null) {
    const result = await removeFile(ctx, source, {
      ssh: target.ssh,
      identity,
    });
    if (result.outcome === "blocked") {
      if (removedNetwork) {
        throw new Error(`Podman network removed, but ${result.reason}`);
      }
      return result;
    }
  }
  await exec({ run: { argv: ["systemctl", "daemon-reload"] } });
  if (
    (await showUnit(exec, service)) !== null ||
    (await identifyFile(ctx, source, target)) !== null ||
    (await readLinks(exec, artifacts)).length !== 0
  ) {
    throw new Error(`could not verify retirement of ${service}`);
  }
  if (network) {
    requireNetworkCheck(
      await networkOperation(exec, "absent", artifacts, identity, network),
    );
  }
  return { outcome: "removed" };
}
