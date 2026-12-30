import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const network: SystemdUnitResource = {
  key: "postgres.network",
  spec: {
    ssh: "athena",
    state: "running",
    preventDestroy: true,
    content: `[Network]
Driver=bridge
Subnet=172.30.0.0/16
Gateway=172.30.0.1
Label=app=postgres

[Install]
WantedBy=default.target
`,
  },
};
