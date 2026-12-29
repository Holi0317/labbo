import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const configDir: SystemdUnitResource = {
  key: "victoriametrics-config-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare VictoriaMetrics configuration directory
Before=victoriametrics.service

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0755 /etc/victoriametrics
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
