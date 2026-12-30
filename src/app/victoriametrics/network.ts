import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const network: SystemdUnitResource = {
  key: "metrics.network",
  spec: {
    ssh: "athena",
    serviceUnit: "metrics-network.service",
    state: "running",
    preventDestroy: true,
    content: `[Network]
Driver=bridge
Subnet=172.29.0.0/16
Gateway=172.29.0.1
Label=app=metrics

[Install]
WantedBy=default.target
`,
  },
};
