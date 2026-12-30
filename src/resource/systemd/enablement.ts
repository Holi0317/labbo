import { readFileSync } from "node:fs";
import { dirname } from "node:path/posix";
import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";
import { FileIdentitySchema } from "../file/service.ts";
import type { SshTarget } from "../ssh/service.ts";
import { UnitNameSchema, type Layout, type ResolvedUnit } from "./layout.ts";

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

/** Unit name used as the base of a Quadlet's .wants directory. */
const WantedByTargetSchema = UnitNameSchema.max(255);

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
    if (!WantedByTargetSchema.validate(target)) {
      throw new TerminalError(`invalid WantedBy target '${target}'`);
    }
  }
  return wantedBy;
}

export function wantedLinks(layout: Layout, content?: string): string[] {
  const targets = wantedByTargets(content ?? "");
  return [...new Set(targets)].map(
    (target) => `/etc/systemd/system/${target}.wants/${layout.service}`,
  );
}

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
  layout: ResolvedUnit,
  enabled: boolean,
  desiredLinks: string[] | undefined,
  trackSource: boolean,
): Promise<Link[]> {
  const trackLinks = trackSource && enabled;
  const before =
    desiredLinks || trackLinks ? await readLinks(exec, layout) : [];
  if (desiredLinks) {
    await setQuadletLinks(exec, layout, before, desiredLinks, enabled);
  } else {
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
  }
  if (!trackLinks) {
    return [];
  }
  const preexisting = new Set(before.map((link) => link.path));
  return (await readLinks(exec, layout)).filter(
    (link) => link.target === layout.fragment && !preexisting.has(link.path),
  );
}

// systemctl enable refuses generated units. Point persistent .wants links
// at the generated fragment, not the Quadlet source.
async function setQuadletLinks(
  exec: UnitExec,
  layout: Layout,
  current: Link[],
  desiredLinks: string[],
  enabled: boolean,
) {
  for (const link of desiredLinks) {
    const existing = current.find((item) => item.path === link);
    if (existing && existing.target !== layout.fragment) {
      throw new TerminalError("unit enablement points at a different artifact");
    }
    if (enabled && !existing) {
      const wantsDirectory = dirname(link);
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
