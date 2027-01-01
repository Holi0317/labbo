import type { SystemdUnitResource } from "../../resource/systemd/unit.model.ts";

export const configDir: SystemdUnitResource = {
  key: "caddy-config-dir.service",
  spec: {
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare Caddy persistent configuration directory
RequiresMountsFor=/srv/persistent
Before=caddy.service

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 1000 -m 0750 /srv/persistent/caddy/config
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
