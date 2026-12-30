import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";

/**
 * Systemd unit name.
 *
 * This can reject valid systemd unit names. For example:
 * - `-.mount`
 * - `svc@thing.service`
 *
 * They might work with the current codebase without any modification, but we
 * just don't have any usecase yet and they might require special cases
 * somewhere.
 * If a usecase requires such units, loosen this regex to support them.
 */
export const UnitNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9:._\\-]*$/);

const QUADLET_TYPES = [
  "container",
  "network",
  "volume",
  "pod",
  "kube",
  "image",
  "build",
] as const;
type QuadletType = (typeof QUADLET_TYPES)[number];

/** Expected mapping saved in the ownership binding for later verification. */
export const LayoutSchema = z.strictObject({
  /**
   * Expected source file path on the host,
   * e.g. `/etc/containers/systemd/ingress.network`.
   */
  source: z.string(),

  /**
   * Unit name passed to systemctl.
   *
   * Unless explicitly overridden:
   * - Native units use their filename.
   * - Bare names gain a `.service` suffix, e.g. `myservice` becomes `myservice.service`.
   * - Quadlets use their generated service name,
   *   e.g. `ingress.network` becomes `ingress-network.service`.
   */
  service: z.string(),

  /**
   * Expected systemd FragmentPath.
   *
   * - For native units, this equals `source`.
   * - For Quadlets, this points to the generated unit file,
   *   e.g. `/run/systemd/generator/ingress-network.service`.
   */
  fragment: z.string(),
});
export type Layout = z.output<typeof LayoutSchema>;

/**
 * A unit's layout and source classification, derived without querying the host.
 * Only the layout is persisted; `kind` and `type` describe the source, not the
 * generated unit.
 *
 * @example `backup.timer` is native, type `timer`, and controls `backup.timer`.
 * @example `ingress.network` is a Quadlet, type `network`, and controls `ingress-network.service`.
 */
export type ResolvedUnit = Layout & {
  /** Source basename without its final suffix, before generator renaming. */
  name: string;
  /** True when a service override changes the default mapping. */
  customMapping: boolean;
} & (
    | {
        /** systemd reads the source directly. */
        kind: "native";
        /** Unit suffix without the dot; a bare name defaults to `service`. */
        type: string;
      }
    | {
        /** Podman's generator translates the source into a systemd service. */
        kind: "quadlet";
        /** Quadlet suffix without the dot, e.g. `container` or `network`. */
        type: QuadletType;
      }
  );

/** Resolve the source key and the systemd unit it controls, which may be generated. */
export function resolveUnit(key: string, override?: string): ResolvedUnit {
  const dot = key.lastIndexOf(".");
  const name = dot === -1 ? key : key.slice(0, dot);
  const type = dot === -1 ? "service" : key.slice(dot + 1);
  const quadlet = QUADLET_TYPES.find((suffix) => suffix === type);
  const directory = quadlet ? "/etc/containers/systemd" : "/etc/systemd/system";
  const source = `${directory}/${key}`;
  const defaultService = quadlet
    ? generatedService(name, quadlet)
    : dot === -1
      ? `${name}.service`
      : key;
  const service = override ?? defaultService;
  if (!UnitNameSchema.validate(key) || !UnitNameSchema.validate(service)) {
    throw new TerminalError(
      "unit source or service is not a canonical address",
    );
  }
  return {
    name,
    ...(quadlet
      ? { kind: "quadlet" as const, type: quadlet }
      : { kind: "native" as const, type }),
    source,
    service,
    fragment: quadlet ? `/run/systemd/generator/${service}` : source,
    customMapping: service !== defaultService,
  };
}

// Use ingress-network.service in systemd dependencies but ingress.network in Quadlet references.
function generatedService(name: string, type: QuadletType): string {
  const stem = name.replaceAll(".", "-");
  return type === "container" || type === "image"
    ? `${stem}.service`
    : `${stem}-${type}.service`;
}
