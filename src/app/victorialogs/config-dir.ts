import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const configDir: SystemdUnitResource = {
  key: "victorialogs-vector-config-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare Vector log shipper configuration directory
Before=log-shipper.service

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0755 /etc/vector
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
