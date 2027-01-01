import type { SystemdUnitResource } from "../../resource/systemd/unit.model.ts";

export const network: SystemdUnitResource = {
  key: "ingress.network",
  spec: {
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
