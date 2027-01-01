import { readFileSync } from "node:fs";
import * as z from "zod";
import { FileIdentitySchema } from "../file/file.model.ts";
import type { SshTarget } from "../ssh/ssh.model.ts";
import type { Layout } from "./layout.ts";

type UnitExec = SshTarget["exec"];

const LINK_SCRIPT = readFileSync(
  new URL("./unit-links.py", import.meta.url),
  "utf8",
);

/** A recreated symlink can have the same path and target but a new identity. */
export const LinkSchema = z.strictObject({
  path: z.string(),
  target: z.string().nullable(),
  identity: FileIdentitySchema,
});
export type Link = z.output<typeof LinkSchema>;

/** Link inspection or a refusal to remove links that no longer match. */
const LinkResultSchema = z.union([
  z.strictObject({ links: z.array(LinkSchema) }),
  z.strictObject({ blocked: z.string() }),
]);

export async function unitLinks(
  exec: UnitExec,
  layout: Layout,
  disable?: Link[],
) {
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

export async function readLinks(
  exec: UnitExec,
  layout: Layout,
): Promise<Link[]> {
  const result = await unitLinks(exec, layout);
  if ("blocked" in result) {
    throw new Error(result.blocked);
  }
  return result.links;
}

export function matchesLinks(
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

export async function setEnablement(
  exec: UnitExec,
  layout: Layout,
  enabled: boolean,
  trackSource: boolean,
): Promise<Link[]> {
  const before =
    trackSource && enabled
      ? new Set((await readLinks(exec, layout)).map((link) => link.path))
      : undefined;
  await exec({
    run: {
      argv: ["systemctl", enabled ? "enable" : "disable", "--", layout.service],
    },
    timeoutSec: 60,
  });
  if (before === undefined) {
    return [];
  }
  return (await readLinks(exec, layout)).filter(
    (link) => link.target === layout.fragment && !before.has(link.path),
  );
}
