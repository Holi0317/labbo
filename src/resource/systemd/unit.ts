import { readFileSync } from "node:fs";
import type * as restate from "@restatedev/restate-sdk";
import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";
import { sha256 } from "../../common/checksum.ts";
import { defineModel, modelErrorMessage } from "../../runtime/model.ts";
import type { DestroyResult } from "../../runtime/ownership.ts";
import { SecretReferencesSchema } from "../../secrets/store.ts";
import { SshProfileNameSchema } from "../ssh/profiles.ts";
import { sshTarget, type SshTarget } from "../ssh/service.ts";
import { resolveSshPin } from "../ssh/target.ts";
import {
  file,
  FileIdentitySchema,
  identifyFile,
  removeFile,
} from "../file/service.ts";
import { parseSystemctlShow } from "./properties.ts";

const PREVENT_DESTROY_DEFAULT = true;
const UNIT_NAME_RE = /^[A-Za-z0-9:._\\-]+(?:@[A-Za-z0-9:._\\-]*)?$/;
const QUADLET_EXTENSIONS: Record<string, true> = {
  container: true,
  network: true,
  volume: true,
  pod: true,
  kube: true,
  image: true,
  build: true,
};

const LINK_SCRIPT = readFileSync(
  new URL("./unit-links.py", import.meta.url),
  "utf8",
);
const NETWORK_SCRIPT = readFileSync(
  new URL("./quadlet-network.py", import.meta.url),
  "utf8",
);

/** Identifies the Podman network created by a managed apply, not just its source. */
const NetworkProofSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
  id: z.string().regex(/^[a-f0-9]{64}$/),
  created: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/),
  marker: z.string().regex(/^[a-f0-9]{64}$/),
});
/** A recreated symlink can have the same path and target but a new identity. */
const LinkSchema = z.strictObject({
  path: z.string(),
  target: z.string().nullable(),
  identity: FileIdentitySchema,
});
/** The source we write, the unit we control and the file systemd loaded. */
const LayoutSchema = z.strictObject({
  source: z.string(),
  service: z.string(),
  fragment: z.string(),
});
/** Artifacts bound for retirement, without unit contents or secret references. */
const UnitDestroySpecSchema = LayoutSchema.extend({
  ssh: SshProfileNameSchema,
  identity: FileIdentitySchema,
  links: z.array(LinkSchema),
  network: NetworkProofSchema.optional(),
});
type Link = z.output<typeof LinkSchema>;
type Layout = z.output<typeof LayoutSchema>;
type UnitArtifacts = z.output<typeof UnitDestroySpecSchema>;
type UnitExec = SshTarget["exec"];
type NetworkProof = z.output<typeof NetworkProofSchema>;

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

export interface UnitApplyResult {
  /** Source file changes only, not enablement or process transitions. */
  changed: boolean;
  action: "start" | "restart" | "reload" | null;
  artifacts?: UnitArtifacts & { created: boolean };
}

export interface SystemdUnitResource {
  /** Source name, or an absolute path only outside its default directory. */
  key: string;
  spec: SystemdUnitSpec;
}

function isQuadlet(unitPath: string): boolean {
  const name = unitPath.split("/").pop() ?? unitPath;
  const dot = name.lastIndexOf(".");
  const extension = dot === -1 ? "" : name.slice(dot + 1);
  return QUADLET_EXTENSIONS[extension] === true;
}

/** Resolve a unit key to its system-mode source path on the remote host. */
export function unitFilePath(unitPath: string): string {
  if (unitPath.startsWith("/")) return unitPath;
  const directory = isQuadlet(unitPath)
    ? "/etc/containers/systemd"
    : "/etc/systemd/system";
  return `${directory}/${unitPath}`;
}

/**
 * Use the generated name in systemd dependencies (`ingress-network.service`),
 * but the source name in Quadlet references (`Network=ingress.network`).
 */
export function serviceUnitFor(unitPath: string): string {
  const name = unitPath.split("/").pop() ?? unitPath;
  const dot = name.lastIndexOf(".");
  if (dot === -1) return `${name}.service`;
  const stem = name.slice(0, dot).replaceAll(".", "-");
  const ext = name.slice(dot + 1);
  if (ext === "container" || ext === "image") return `${stem}.service`;
  if (QUADLET_EXTENSIONS[ext] === true) return `${stem}-${ext}.service`;
  return name;
}

function wantedByTargets(content: string): string[] {
  const targets: string[] = [];
  let inInstall = false;
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inInstall = trimmed === "[Install]";
      continue;
    }
    if (inInstall && trimmed.toLowerCase().startsWith("wantedby=")) {
      targets.push(...trimmed.slice("wantedby=".length).trim().split(/\s+/));
    }
  }
  const result = targets.filter(Boolean);
  const wantedBy = result.length > 0 ? result : ["default.target"];
  for (const target of wantedBy) {
    if (target.length > 255 || !UNIT_NAME_RE.test(target)) {
      throw new TerminalError(`invalid WantedBy target '${target}'`);
    }
  }
  return wantedBy;
}

function unitLayout(key: string, override?: string): Layout {
  const source = unitFilePath(key);
  const basename = source.slice(source.lastIndexOf("/") + 1);
  const service = override ?? serviceUnitFor(key);
  if (
    source
      .slice(1)
      .split("/")
      .some((part) => part === "" || part === "." || part === "..") ||
    !UNIT_NAME_RE.test(basename) ||
    !UNIT_NAME_RE.test(service) ||
    service.startsWith("-") ||
    (key.startsWith("/") && source === unitFilePath(basename))
  ) {
    throw new TerminalError(
      "unit source or service is not a canonical address",
    );
  }
  return {
    source,
    service,
    fragment: isQuadlet(key) ? `/run/systemd/generator/${service}` : source,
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

async function showUnit(exec: UnitExec, service: string) {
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
    if (load === "not-found" && active === "inactive" && fragment === null)
      return null;
    if (result.exitCode === 0 && id && path !== undefined) {
      return { id, load, active, enabled: enabled || null, fragment };
    }
  }
  throw new Error(`could not confirm systemd state for ${service}`);
}

/** Link inspection or a refusal to remove links that no longer match. */
const LinkResultSchema = z.union([
  z.strictObject({ links: z.array(LinkSchema) }),
  z.strictObject({ blocked: z.string() }),
]);

async function unitLinks(exec: UnitExec, layout: Layout, disable?: Link[]) {
  const result = await exec({
    run: { script: LINK_SCRIPT, shell: "python" },
    env: {
      UNIT: layout.service,
      FRAGMENT: layout.fragment,
      ...(disable && { LINKS: JSON.stringify(disable) }),
    },
    timeoutSec: 60,
  });
  return LinkResultSchema.parse(JSON.parse(result.stdout));
}

async function readLinks(exec: UnitExec, layout: Layout): Promise<Link[]> {
  const result = await unitLinks(exec, layout);
  if ("blocked" in result) throw new Error(result.blocked);
  return result.links;
}

function matchesLinks(
  current: Link[],
  owned: Link[],
  fragment: string,
): boolean {
  const expected = new Map(owned.map((link) => [link.path, link]));
  return current.every(
    (link) =>
      link.target === fragment &&
      expected.get(link.path)?.identity === link.identity,
  );
}

async function setEnablement(
  exec: UnitExec,
  key: string,
  layout: Layout,
  spec: SystemdUnitSpec,
  current: Link[],
  enabled: boolean,
): Promise<void> {
  if (!isQuadlet(key)) {
    await exec({
      run: {
        argv: [
          "systemctl",
          enabled ? "enable" : "disable",
          "--",
          layout.service,
        ],
      },
      timeoutSec: 60,
    });
    return;
  }

  // systemctl enable refuses generated units. Point persistent .wants links
  // at the generated fragment, not the Quadlet source.
  const targets =
    spec.content === undefined
      ? ["default.target"]
      : wantedByTargets(spec.content);
  for (const wantedBy of new Set(targets)) {
    const wantsDirectory = `/etc/systemd/system/${wantedBy}.wants`;
    const link = `${wantsDirectory}/${layout.service}`;
    const existing = current.find((item) => item.path === link);
    if (existing && existing.target !== layout.fragment) {
      throw new TerminalError("unit enablement points at a different artifact");
    }
    if (enabled && !existing) {
      await exec({
        run: { argv: ["install", "-d", "-m", "0755", wantsDirectory] },
        timeoutSec: 60,
      });
      await exec({
        run: { argv: ["ln", "-sT", "--", layout.fragment, link] },
        timeoutSec: 60,
      });
    } else if (!enabled && existing) {
      await exec({ run: { argv: ["unlink", "--", link] }, timeoutSec: 60 });
    }
  }
}

function unsupported(
  key: string,
  layout: Layout,
  managed = false,
): string | undefined {
  if (key.endsWith(".network")) {
    if (!managed)
      return "Quadlet network retirement requires an owned runtime binding";
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.network$/.test(key))
      return "this Quadlet network source mapping is unsupported";
  } else if (isQuadlet(key) && !key.endsWith(".container")) {
    return "this Quadlet kind has no verified retirement contract";
  }
  if (key.startsWith("/") || layout.service !== serviceUnitFor(key))
    return "custom unit mappings have no verified retirement contract";
}

/** Replies from the host-side Quadlet network lifecycle helper. */
const NetworkResultSchema = z.union([
  z.strictObject({
    proof: NetworkProofSchema.extend({
      marker: NetworkProofSchema.shape.marker.nullable(),
    }).nullable(),
  }),
  z.strictObject({ outcome: z.enum(["removed", "alreadyAbsent"]) }),
  z.strictObject({ blocked: z.string() }),
  z.strictObject({ error: z.string() }),
  z.strictObject({ ok: z.literal(true) }),
]);
type NetworkResult = z.output<typeof NetworkResultSchema>;

async function networkOperation(
  exec: UnitExec,
  action: "prepare" | "inspect" | "check" | "retire" | "absent",
  { source, service, fragment }: Layout,
  identity: string | null,
  proof?: NetworkProof,
  links?: Link[],
): Promise<NetworkResult> {
  const result = await exec({
    run: { script: NETWORK_SCRIPT, shell: "python" },
    env: {
      ACTION: `network-${action}`,
      NETWORK_REQUEST: JSON.stringify({
        source,
        service,
        fragment,
        identity,
        proof,
        links,
      }),
    },
    timeoutSec: 120,
  });
  const checked = NetworkResultSchema.parse(JSON.parse(result.stdout));
  if ("error" in checked) throw new Error(checked.error);
  return checked;
}

function networkProof(result: NetworkResult): NetworkProof | undefined {
  return "proof" in result && result.proof?.marker
    ? { ...result.proof, marker: result.proof.marker }
    : undefined;
}

function sameNetwork(
  current: NetworkProof | undefined,
  expected: NetworkProof,
) {
  return (
    current?.name === expected.name &&
    current.id === expected.id &&
    current.created === expected.created &&
    current.marker === expected.marker
  );
}

function requireNetworkCheck(result: NetworkResult) {
  if ("blocked" in result) throw new TerminalError(result.blocked);
  if (!("ok" in result))
    throw new Error("could not verify Quadlet network state");
}

function fileSpec(spec: SystemdUnitSpec & { ssh: string }, content: string) {
  return {
    ssh: spec.ssh,
    content,
    secretReferences: spec.secretReferences,
    mode: "0644",
    owner: "0",
    group: "0",
  };
}

async function retireUnit(
  ctx: restate.ObjectContext,
  target: { ssh: string },
  artifacts: Layout & {
    identity: string | null;
    links: Link[];
    network?: NetworkProof;
  },
): Promise<DestroyResult> {
  const { source, fragment, service, identity, links, network } = artifacts;
  const isNetwork = ctx.key.endsWith(".network");
  const reason = unsupported(ctx.key, artifacts, true);
  if (reason) return { outcome: "blocked", reason };
  if (isNetwork && network === undefined)
    return {
      outcome: "blocked",
      reason: "no verified Podman network incarnation was bound",
    };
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
    if ("blocked" in checked)
      return { outcome: "blocked", reason: checked.blocked };
    if (!("outcome" in checked))
      throw new Error("could not verify network retirement");
    removedNetwork = checked.outcome === "removed";
  }
  if (current === null && running === null && liveLinks.length === 0)
    return { outcome: removedNetwork ? "removed" : "alreadyAbsent" };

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
    if (removedNetwork)
      throw new Error(`Podman network removed, but ${disabled.blocked}`);
    return { outcome: "blocked", reason: disabled.blocked };
  }
  if (disabled.links.length !== 0)
    throw new Error(`could not verify that ${service} was disabled`);
  if (identity !== null) {
    const result = await removeFile(ctx, source, {
      ssh: target.ssh,
      identity,
    });
    if (result.outcome === "blocked") {
      if (removedNetwork)
        throw new Error(`Podman network removed, but ${result.reason}`);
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
  if (network)
    requireNetworkCheck(
      await networkOperation(exec, "absent", artifacts, identity, network),
    );
  return { outcome: "removed" };
}

/**
 * Raw units and Quadlets share one lifecycle. Reloading systemd picks up a
 * changed definition but doesn't restart a running service. The workflow
 * decides when a restart is safe.
 */
export const systemdUnit = defineModel({
  name: "SystemdUnit",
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
    handler: async ({ ctx, key, spec }): Promise<UnitRefreshResult> => {
      const layout = unitLayout(key, spec.serviceUnit);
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
        if (isQuadlet(key)) {
          const links = await readLinks(exec, layout);
          const targets =
            spec.content === undefined
              ? ["default.target"]
              : wantedByTargets(spec.content);
          enablementMatch = targets.every((wantedBy) => {
            const link = links.find(
              ({ path }) =>
                path ===
                `/etc/systemd/system/${wantedBy}.wants/${layout.service}`,
            );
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
    },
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
      const layout = unitLayout(key, spec.serviceUnit);
      const { exec } = sshTarget(ctx, spec.ssh);
      const previous =
        managedBinding === undefined
          ? undefined
          : UnitDestroySpecSchema.parse(managedBinding);
      let written;
      if (spec.content !== undefined) {
        if (isQuadlet(key) && spec.enabled !== undefined)
          wantedByTargets(spec.content);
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
        key.endsWith(".network") &&
        !unsupported(key, layout, true);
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
        if ("blocked" in prepared) throw new TerminalError(prepared.blocked);
        expectedNetwork = networkProof(prepared);
        if (!expectedNetwork)
          throw new Error("could not verify creation of the Quadlet network");
      }
      let links: Link[] = [];
      if (spec.enabled !== undefined) {
        const before =
          isQuadlet(key) || (written !== undefined && spec.enabled)
            ? await readLinks(exec, layout)
            : [];
        await setEnablement(exec, key, layout, spec, before, spec.enabled);
        if (written && spec.enabled) {
          const preexisting = new Set(before.map((link) => link.path));
          links = (await readLinks(exec, layout)).filter(
            (link) =>
              link.target === layout.fragment && !preexisting.has(link.path),
          );
        }
      }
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
        if (!sameNetwork(observed, expectedNetwork))
          throw new Error("could not verify the Quadlet network after apply");
        network = expectedNetwork;
      }
      return {
        changed,
        action: executedAction,
        ...(written && {
          artifacts: {
            ...layout,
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
      const layout = unitLayout(key, spec.serviceUnit);
      const reason = unsupported(key, layout);
      if (reason) throw new TerminalError(reason);
      const observed = await ctx.objectClient(file, layout.source).refresh({
        spec: fileSpec(spec, spec.content),
      });
      const identity = observed.observed.identity;
      if (identity !== null && !observed.converged) {
        throw new TerminalError("unit source does not match the declared file");
      }
      const declared = new Set(
        wantedByTargets(spec.content).map(
          (wantedBy) =>
            `/etc/systemd/system/${wantedBy}.wants/${layout.service}`,
        ),
      );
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
      if (result.outcome === "blocked") throw new TerminalError(result.reason);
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
      const layout = unitLayout(key, spec.serviceUnit);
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
      if (destroySpec.network)
        requireNetworkCheck(
          await networkOperation(
            exec,
            "check",
            layout,
            identity,
            destroySpec.network,
          ),
        );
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
      if (spec.content === undefined) return { kind: "external" };
      if (!applied.artifacts) return { kind: "unknown" };
      const { created, ...artifacts } = applied.artifacts;
      if (key.endsWith(".network") && !artifacts.network)
        return { kind: "unknown" };
      if (
        artifacts.identity !== refreshed.observed.sourceIdentity ||
        artifacts.fragment !== refreshed.observed.fragment ||
        (!created && previous.kind !== "owned")
      )
        return { kind: "unknown" };
      const links = new Map<string, Link>();
      if (previous.kind === "owned") {
        for (const link of previous.destroySpec.links)
          links.set(link.path, link);
      }
      for (const link of artifacts.links) links.set(link.path, link);
      return {
        kind: "owned",
        destroySpec: { ...artifacts, links: [...links.values()] },
      };
    },
    destroy: ({ ctx, spec }) => retireUnit(ctx, spec, spec),
  },
});
