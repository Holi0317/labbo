import { readFileSync } from "node:fs";
import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";
import type { SshTarget } from "../ssh/ssh.model.ts";
import type { Link } from "./enablement.ts";
import type { Layout } from "./layout.ts";

type UnitExec = SshTarget["exec"];

const NETWORK_SCRIPT = readFileSync(
  new URL("./quadlet-network.py", import.meta.url),
  "utf8",
);

/** Podman network name supported by the host-side lifecycle helper. */
export const NetworkNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/);

/** Identifies the Podman network created by a managed apply, not just its source. */
export const NetworkProofSchema = z.strictObject({
  name: NetworkNameSchema,
  id: z.string().regex(/^[a-f0-9]{64}$/),
  created: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/),
  marker: z.string().regex(/^[a-f0-9]{64}$/),
});
export type NetworkProof = z.output<typeof NetworkProofSchema>;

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

export async function networkOperation(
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
  if ("error" in checked) {
    throw new Error(checked.error);
  }
  return checked;
}

export function networkProof(result: NetworkResult): NetworkProof | undefined {
  return "proof" in result && result.proof?.marker
    ? { ...result.proof, marker: result.proof.marker }
    : undefined;
}

export function sameNetwork(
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

export function requireNetworkCheck(result: NetworkResult) {
  if ("blocked" in result) {
    throw new TerminalError(result.blocked);
  }
  if (!("ok" in result)) {
    throw new Error("could not verify Quadlet network state");
  }
}
