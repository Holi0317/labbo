import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const podmanPruneService: SystemdUnitResource = {
  key: "podman-image-prune.service",
  spec: {
    ssh: "athena",
    enabled: false,
    state: "stopped",
    preventDestroy: true,
    content: `[Unit]
Description=Prune dangling Podman images

[Service]
Type=oneshot
ExecStart=/usr/bin/podman image prune -f
`,
  },
};

export const podmanPruneTimer: SystemdUnitResource = {
  key: "podman-image-prune.timer",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Weekly prune of dangling Podman images

[Timer]
OnCalendar=Sun *-*-* 04:00:00
Persistent=true

[Install]
WantedBy=timers.target
`,
  },
};

/**
 * The OS supplies journald as a static unit without an [Install] section.
 * Manage its process, not its file or enablement.
 */
export const journaldUnit: SystemdUnitResource = {
  key: "systemd-journald.service",
  spec: {
    ssh: "athena",
    state: "running",
  },
};
