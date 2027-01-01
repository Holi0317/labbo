import type { SystemdUnitResource } from "../../resource/systemd/unit.model.ts";

export const network: SystemdUnitResource = {
  key: "valkey.network",
  spec: {
    state: "running",
    preventDestroy: true,
    content: `[Network]
Driver=bridge
Subnet=172.33.0.0/16
Gateway=172.33.0.1

[Install]
WantedBy=default.target
`,
  },
};
