import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadSshConfig } from "./profiles.ts";

const config = `
name: athena
host: athena.example
user: root
hostKeyFingerprint: SHA256:${"A".repeat(43)}
sudo: true
`;

function withConfig(content: string, check: (path: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "labbo-ssh-config-"));
  try {
    const path = join(directory, "ssh.yaml");
    writeFileSync(path, content);
    check(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("defaults the port and timeout on a single configured target", ({
  expect,
}) => {
  withConfig(config, (path) => {
    expect(loadSshConfig(path)).toEqual({
      name: "athena",
      host: "athena.example",
      port: 22,
      user: "root",
      hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
      connectTimeoutSec: 30,
      sudo: true,
    });
  });
});

it("honors a custom connection timeout", ({ expect }) => {
  withConfig(`${config}connectTimeoutSec: 5\n`, (path) => {
    expect(loadSshConfig(path).connectTimeoutSec).toBe(5);
  });
});

it.each([
  ["an unprivileged target", config.replace("sudo: true", "sudo: false")],
  ["an invalid host key pin", config.replace("A".repeat(43), "bogus")],
  ["a profile registry", "defaultProfile: athena\nprofiles: []\n"],
])("rejects %s", (_reason, content) => {
  withConfig(content, (path) => {
    expect(() => loadSshConfig(path)).toThrow("invalid SSH configuration");
  });
});
