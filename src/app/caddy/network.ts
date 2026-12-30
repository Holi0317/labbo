import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const network: SystemdUnitResource = {
  key: "ingress.network",
  spec: {
    ssh: "athena",
    serviceUnit: "ingress-network.service",
    state: "running",
    preventDestroy: true,
    content: `[Network]
Driver=bridge
IPv6=true
Subnet=172.31.0.0/16
Gateway=172.31.0.1
Label=app=ingress

[Install]
WantedBy=default.target
`,
  },
};
