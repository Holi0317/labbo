import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * The running container keeps the health check password it was created
 * with. Updating the unit alone does not rotate that credential.
 */
export const container: SystemdUnitResource = {
  key: "valkey.container",
  spec: {
    ssh: "athena",
    state: "running",
    preventDestroy: true,
    secretReferences: {
      adminPassword: "valkey/admin-password",
    },
    content: `[Unit]
Description=Shared Valkey cache
Wants=valkey-network.service
After=valkey-network.service valkey-data-dir.service
Requires=valkey-data-dir.service
RequiresMountsFor=/srv/persistent/valkey

[Container]
Image=docker.io/valkey/valkey:9.1.2-alpine
ContainerName=valkey
User=999:1000
Volume=/srv/persistent/valkey/data:/data:Z
Network=valkey.network
Notify=healthy
HealthCmd=valkey-cli --no-auth-warning -a {{secret:adminPassword}} ping | grep -qx PONG
Exec=--dir /data --appendonly yes --appendfsync everysec --save 900 1 --maxmemory 512mb --maxmemory-policy allkeys-lru --aclfile /data/users.acl --unixsocket /data/valkey.sock --unixsocketperm 700
HealthTimeout=5s
HealthRetries=5
HealthStartPeriod=15s

[Service]
MemoryMax=768M
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`,
  },
};
