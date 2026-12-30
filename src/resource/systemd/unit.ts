import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";
import { sha256 } from "../../common/checksum.ts";
import { defineModel, modelErrorMessage } from "../../runtime/model.ts";
import { SecretReferencesSchema } from "../../secrets/store.ts";
import { file, identifyFile } from "../file/service.ts";
import { SshProfileNameSchema } from "../ssh/profiles.ts";
import { sshTarget } from "../ssh/service.ts";
import { resolveSshPin } from "../ssh/target.ts";
import {
  matchesLinks,
  readLinks,
  setEnablement,
  wantedLinks,
  type Link,
} from "./enablement.ts";
import { resolveUnit, UnitNameSchema } from "./layout.ts";
import {
  networkOperation,
  networkProof,
  requireNetworkCheck,
  sameNetwork,
  type NetworkProof,
} from "./network.ts";
import { fileSpec, observeUnit, showUnit } from "./observation.ts";
import {
  retireUnit,
  UnitDestroySpecSchema,
  unsupportedRetirement,
  type UnitArtifacts,
} from "./retirement.ts";

const PREVENT_DESTROY_DEFAULT = true;

/** Desired state of a system unit or Quadlet, independent of one-off actions. */
export const SystemdUnitSpecSchema = z.strictObject({
  /** Omit for an externally supplied unit, e.g. a package's static service. */
  content: z.string().optional(),
  /** Logical references keyed by secret placeholder name. */
  secretReferences: SecretReferencesSchema.optional(),
  /** Name of the SSH connection profile. */
  ssh: SshProfileNameSchema.optional(),
  /** systemctl target; default derives from the key per generator mapping. */
  serviceUnit: z.string().optional(),
  /** Desired systemd enablement; undefined leaves enablement unmanaged. */
  enabled: z.boolean().optional(),
  /** Desired process state; undefined leaves active state unmanaged. */
  state: z.enum(["running", "stopped"]).optional(),
  /** Source deletion is protected by default, even for a unit we created. */
  preventDestroy: z.boolean().optional(),
});

export type SystemdUnitSpec = z.input<typeof SystemdUnitSpecSchema>;

/** An explicit process action, not a persistent state such as "running". */
const UnitActionSchema = z.enum(["start", "restart", "reload"]);
/** Run the action on source changes, or unconditionally when forced. */
const UnitApplyArgsSchema = z.strictObject({
  action: UnitActionSchema.optional(),
  force: z.boolean().optional(),
});

export interface UnitProcess {
  action?: z.infer<typeof UnitActionSchema>;
  force?: boolean;
}

export interface UnitApplyResult {
  /** Source file changes only, not enablement or process transitions. */
  changed: boolean;
  action: "start" | "restart" | "reload" | null;
  artifacts?: UnitArtifacts & { created: boolean };
}

export interface SystemdUnitResource {
  /** Source filename without a directory, e.g. `ingress.network`. */
  key: string;
  spec: SystemdUnitSpec;
}

/**
 * Raw units and Quadlets share one lifecycle. Reloading systemd picks up a
 * changed definition but doesn't restart a running service. The workflow
 * decides when a restart is safe.
 */
export const systemdUnit = defineModel({
  name: "SystemdUnit",
  keySchema: UnitNameSchema,
  spec: SystemdUnitSpecSchema,
  resolveSpec: async (ctx, spec) => ({
    ...spec,
    ...(await resolveSshPin(ctx, "resolve-unit-target", spec.ssh)),
  }),
  snapshotSpec: (spec) => {
    const { content, fingerprint: _fingerprint, ...safeSpec } = spec;
    return {
      ...safeSpec,
      contentDigest: content === undefined ? null : sha256(content),
    };
  },
  snapshotError: (error, spec) => modelErrorMessage(error, [spec.content]),

  refresh: {
    handler: async ({ ctx, key, spec }) =>
      observeUnit(ctx, resolveUnit(key, spec.serviceUnit), spec),
  },

  apply: {
    args: UnitApplyArgsSchema,
    handler: async ({
      ctx,
      key,
      spec,
      args,
      management,
      managedBinding,
    }): Promise<UnitApplyResult> => {
      const { action, force } = args;
      const layout = resolveUnit(key, spec.serviceUnit);
      const { exec } = sshTarget(ctx, spec.ssh);
      const previous =
        managedBinding === undefined
          ? undefined
          : UnitDestroySpecSchema.parse(managedBinding);
      const desiredLinks =
        layout.kind === "quadlet" && spec.enabled !== undefined
          ? wantedLinks(layout, spec.content)
          : undefined;
      let written;
      if (spec.content !== undefined) {
        const loaded = await showUnit(exec, layout.service);
        if (
          loaded &&
          (loaded.id !== layout.service || loaded.fragment !== layout.fragment)
        ) {
          throw new TerminalError("systemd is using a different unit fragment");
        }
        const directory = layout.source.slice(
          0,
          layout.source.lastIndexOf("/"),
        );
        await exec({
          run: { argv: ["install", "-d", "-m", "0755", directory] },
          timeoutSec: 60,
        });
        written = await ctx.objectClient(file, layout.source).apply({
          spec: fileSpec(spec, spec.content),
          ...(previous && { expectedIdentity: previous.identity }),
        });
      }
      const changed = written?.changed ?? false;
      await exec({ run: { argv: ["systemctl", "daemon-reload"] } });
      let expectedNetwork = previous?.network;
      const manageNetwork =
        management !== undefined &&
        layout.type === "network" &&
        !unsupportedRetirement(layout, true);
      if (manageNetwork && written && expectedNetwork) {
        requireNetworkCheck(
          await networkOperation(
            exec,
            "check",
            layout,
            written.identity,
            expectedNetwork,
          ),
        );
      } else if (
        manageNetwork &&
        management === "managed" &&
        written?.created &&
        spec.preventDestroy === false &&
        spec.state === "running"
      ) {
        const prepared = await networkOperation(
          exec,
          "prepare",
          layout,
          written.identity,
        );
        if ("blocked" in prepared) {
          throw new TerminalError(prepared.blocked);
        }
        expectedNetwork = networkProof(prepared);
        if (!expectedNetwork) {
          throw new Error("could not verify creation of the Quadlet network");
        }
      }
      const links =
        spec.enabled === undefined
          ? []
          : await setEnablement(
              exec,
              layout,
              spec.enabled,
              desiredLinks,
              written !== undefined,
            );
      const stateAction =
        spec.state === undefined
          ? undefined
          : spec.state === "running"
            ? "start"
            : "stop";
      if (stateAction !== undefined) {
        await exec({
          run: { argv: ["systemctl", stateAction, "--", layout.service] },
          timeoutSec: 600,
        });
      }
      let executedAction: UnitApplyResult["action"] = null;
      if (action !== undefined && (changed || force)) {
        if (action !== stateAction) {
          await exec({
            run: { argv: ["systemctl", action, "--", layout.service] },
            timeoutSec: 600,
          });
        }
        executedAction = action;
      }
      let network: NetworkProof | undefined;
      if (manageNetwork && written && expectedNetwork) {
        const observed = networkProof(
          await networkOperation(exec, "inspect", layout, written.identity),
        );
        if (!sameNetwork(observed, expectedNetwork)) {
          throw new Error("could not verify the Quadlet network after apply");
        }
        network = expectedNetwork;
      }
      return {
        changed,
        action: executedAction,
        ...(written && {
          artifacts: {
            source: layout.source,
            service: layout.service,
            fragment: layout.fragment,
            ssh: spec.ssh,
            identity: written.identity,
            created: written.created,
            links,
            ...(network && { network }),
          },
        }),
      };
    },
  },

  destroy: {
    handler: async ({ ctx, key, spec }): Promise<{ destroyed: boolean }> => {
      const prevent = spec.preventDestroy ?? PREVENT_DESTROY_DEFAULT;
      if (prevent) {
        throw new TerminalError(`destroy prevented for ${key}`);
      }
      if (spec.content === undefined) {
        throw new TerminalError(
          "a process-only assertion cannot destroy a unit",
        );
      }
      const layout = resolveUnit(key, spec.serviceUnit);
      const reason = unsupportedRetirement(layout);
      if (reason) {
        throw new TerminalError(reason);
      }
      const observed = await ctx.objectClient(file, layout.source).refresh({
        spec: fileSpec(spec, spec.content),
      });
      const identity = observed.observed.identity;
      if (identity !== null && !observed.converged) {
        throw new TerminalError("unit source does not match the declared file");
      }
      const declared = new Set(wantedLinks(layout, spec.content));
      const links = (
        await readLinks(sshTarget(ctx, spec.ssh).exec, layout)
      ).filter(
        (link) => declared.has(link.path) && link.target === layout.fragment,
      );
      const result = await retireUnit(ctx, spec, {
        ...layout,
        identity,
        links,
      });
      if (result.outcome === "blocked") {
        throw new TerminalError(result.reason);
      }
      return { destroyed: true };
    },
  },
  snapshotApplyResult: ({ changed, action }) => ({ changed, action }),
  ownership: {
    target: (spec) => spec.fingerprint,
    destroySpec: UnitDestroySpecSchema,
    // Forgetting an assertion about an external unit leaves the host untouched.
    protect: (spec) =>
      spec.content !== undefined &&
      (spec.preventDestroy ?? PREVENT_DESTROY_DEFAULT),
    check: async ({ ctx, key, spec, destroySpec }) => {
      const layout = resolveUnit(key, spec.serviceUnit);
      if (
        layout.source !== destroySpec.source ||
        layout.service !== destroySpec.service ||
        layout.fragment !== destroySpec.fragment
      ) {
        throw new TerminalError("unit source or service mapping changed");
      }
      const identity = await identifyFile(ctx, layout.source, spec);
      if (identity !== null && identity !== destroySpec.identity) {
        throw new TerminalError("unit source incarnation changed");
      }
      const { exec } = sshTarget(ctx, spec.ssh);
      if (destroySpec.network) {
        requireNetworkCheck(
          await networkOperation(
            exec,
            "check",
            layout,
            identity,
            destroySpec.network,
          ),
        );
      }
      if (spec.content === undefined) {
        const loaded = await showUnit(exec, layout.service);
        if (
          loaded &&
          (loaded.id !== layout.service || loaded.fragment !== layout.fragment)
        ) {
          throw new TerminalError("systemd is using a different unit fragment");
        }
      }
      if (destroySpec.links.length > 0) {
        const knownPaths = new Set(destroySpec.links.map((link) => link.path));
        const current = (await readLinks(exec, layout)).filter((link) =>
          knownPaths.has(link.path),
        );
        if (!matchesLinks(current, destroySpec.links, layout.fragment)) {
          throw new TerminalError("unit enablement link incarnation changed");
        }
      }
    },
    bind: ({ key, spec, applied, refreshed, previous }) => {
      if (spec.content === undefined) {
        return { kind: "external" };
      }
      if (!applied.artifacts) {
        return { kind: "unknown" };
      }
      const { created, ...artifacts } = applied.artifacts;
      if (
        !artifacts.network &&
        resolveUnit(key, spec.serviceUnit).type === "network"
      ) {
        return { kind: "unknown" };
      }
      if (
        artifacts.identity !== refreshed.observed.sourceIdentity ||
        artifacts.fragment !== refreshed.observed.fragment ||
        (!created && previous.kind !== "owned")
      ) {
        return { kind: "unknown" };
      }
      const links = new Map<string, Link>();
      if (previous.kind === "owned") {
        for (const link of previous.destroySpec.links) {
          links.set(link.path, link);
        }
      }
      for (const link of artifacts.links) {
        links.set(link.path, link);
      }
      return {
        kind: "owned",
        destroySpec: { ...artifacts, links: [...links.values()] },
      };
    },
    destroy: ({ ctx, spec }) => retireUnit(ctx, spec, spec),
  },
});
