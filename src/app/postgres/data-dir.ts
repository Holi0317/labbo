import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * UID and GID 70 belong to the postgres user inside the container.
 */
export const dataDir: SystemdUnitResource = {
  key: "postgres-data-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare PostgreSQL data directory
RequiresMountsFor=/srv/persistent
Before=postgres.service

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 70 -g 70 -m 0750 /srv/persistent/postgres/16
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
