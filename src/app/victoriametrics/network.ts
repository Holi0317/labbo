import type { SystemdUnitResource } from "../../resource/systemd/unit.model.ts";

export const network: SystemdUnitResource = {
  key: "metrics.network",
  spec: {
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
