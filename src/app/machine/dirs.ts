import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const coredumpConfDir: SystemdUnitResource = {
  key: "coredump-conf-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare systemd coredump drop-in directory

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0755 /etc/systemd/coredump.conf.d
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};

export const journaldConfDir: SystemdUnitResource = {
  key: "journald-conf-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare systemd journald drop-in directory

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0755 /etc/systemd/journald.conf.d
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};

export const podmanConfDir: SystemdUnitResource = {
  key: "podman-conf-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare Podman containers.conf drop-in directory

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0755 /etc/containers/containers.conf.d
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};

export const podmanRegistriesDir: SystemdUnitResource = {
  key: "podman-registries-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare Podman registries drop-in directory

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0755 /etc/containers/registries.conf.d
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
