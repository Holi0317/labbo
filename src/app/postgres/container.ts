import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const container: SystemdUnitResource = {
  key: "postgres.container",
  spec: {
    ssh: "athena",
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Postgres 16
Wants=postgres-network.service
After=postgres-network.service postgres-data-dir.service
Requires=postgres-data-dir.service
RequiresMountsFor=/srv/persistent/postgres/16

[Container]
Image=docker.io/library/postgres:16-alpine
ContainerName=postgres
User=70:70
Environment=POSTGRES_USER=postgres
Environment=POSTGRES_DB=postgres
Secret=postgres-superuser,type=env,target=POSTGRES_PASSWORD
Environment=POSTGRES_HOST_AUTH_METHOD=scram-sha-256
Environment=POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --encoding=UTF8 --locale=en_US.UTF8
Volume=/srv/persistent/postgres/16:/var/lib/postgresql/data:Z
PublishPort=127.0.0.1:5432:5432
Network=postgres.network
Notify=healthy
HealthCmd=pg_isready -h 127.0.0.1 -U postgres
HealthInterval=10s
HealthTimeout=5s
HealthRetries=5
HealthStartPeriod=30s

[Service]
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`,
  },
};
