import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * Starting this static oneshot waits for pg_isready. With RemainAfterExit,
 * starting an already active unit does not probe the database again.
 */
export const ready: SystemdUnitResource = {
  key: "postgres-ready.service",
  spec: {
    ssh: "athena",
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Postgres readiness check
Wants=postgres.service
After=postgres.service
Requires=postgres.service

[Service]
Type=oneshot
ExecStart=/usr/bin/podman exec postgres pg_isready -U postgres
RemainAfterExit=yes
`,
  },
};
