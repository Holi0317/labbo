import type { FileResource } from "../../resource/file/service.ts";

export const aptAutoclean: FileResource = {
  key: "/etc/apt/apt.conf.d/99-autoclean",
  spec: {
    ssh: "athena",
    owner: "0",
    group: "0",
    mode: "0644",
    content: `APT::Periodic::AutocleanInterval "7";\n`,
  },
};

export const journaldSize: FileResource = {
  key: "/etc/systemd/journald.conf.d/99-size-limit.conf",
  spec: {
    ssh: "athena",
    owner: "0",
    group: "0",
    mode: "0644",
    content: `[Journal]
SystemMaxUse=512M
RuntimeMaxUse=64M
`,
  },
};

export const coredumpLimit: FileResource = {
  key: "/etc/systemd/coredump.conf.d/99-limit.conf",
  spec: {
    ssh: "athena",
    owner: "0",
    group: "0",
    mode: "0644",
    content: `[Coredump]
Storage=external
MaxUse=1G
`,
  },
};

export const podmanJournaldLogging: FileResource = {
  key: "/etc/containers/containers.conf.d/99-journald-logging.conf",
  spec: {
    ssh: "athena",
    owner: "0",
    group: "0",
    mode: "0644",
    content: `# Route container stdout/stderr into journald so the Vector log shipper
# can forward service logs to VictoriaLogs.
[engine]
log_driver="journald"
`,
  },
};

export const podmanRegistries: FileResource = {
  key: "/etc/containers/registries.conf.d/99-mirror-gcr.conf",
  spec: {
    ssh: "athena",
    owner: "0",
    group: "0",
    mode: "0644",
    content: `[[registry]]
prefix = "docker.io"
location = "docker.io"

[[registry.mirror]]
location = "mirror.gcr.io"
`,
  },
};
