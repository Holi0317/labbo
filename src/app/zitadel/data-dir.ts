import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * Protect the login client PAT that the API writes here during first-instance
 * initialization and the Login UI mounts read-only.
 */
export const dataDir: SystemdUnitResource = {
  key: "zitadel-data-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Prepare protected Zitadel bootstrap state
RequiresMountsFor=/srv/persistent
Before=zitadel-api.service zitadel-login.service

[Service]
Type=oneshot
ExecStart=/usr/bin/install -d -o 0 -g 0 -m 0700 /srv/persistent/zitadel /srv/persistent/zitadel/bootstrap
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
