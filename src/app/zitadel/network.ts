import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * Only this network is private to Zitadel. AppPostgres and AppCaddy manage
 * the database and ingress networks respectively.
 */
export const network: SystemdUnitResource = {
  key: "zitadel.network",
  spec: {
    ssh: "athena",
    state: "running",
    preventDestroy: true,
    content: `[Network]
Driver=bridge
Subnet=172.32.0.0/16
Gateway=172.32.0.1
Label=app=zitadel

[Install]
WantedBy=default.target
`,
  },
};
