import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * Bootstrap creates only the default user. Deleting users.acl to rotate
 * its password would discard every other user. Coordinate changes with
 * the live ACL, vault credential and container health check.
 */
export const dataDir: SystemdUnitResource = {
  key: "valkey-data-dir.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    secretReferences: {
      adminPassword: "valkey/admin-password",
    },
    content: `[Unit]
Description=Prepare Valkey persistent data directory
RequiresMountsFor=/srv/persistent
Before=valkey.service

[Service]
Type=oneshot
Environment=VALKEY_ADMIN_PASSWORD={{secret:adminPassword}}
ExecStart=/usr/bin/install -d -o 999 -g 1000 -m 0750 /srv/persistent/valkey/data
ExecStart=/bin/sh -c 'if [ ! -e /srv/persistent/valkey/data/users.acl ]; then hash=$(printf %%s "$VALKEY_ADMIN_PASSWORD" | sha256sum | cut -d" " -f1); printf "user default on #%%s ~* &* +@all\\n" "$hash" > /srv/persistent/valkey/data/users.acl; fi; chown 999:1000 /srv/persistent/valkey/data/users.acl; chmod 600 /srv/persistent/valkey/data/users.acl'
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
