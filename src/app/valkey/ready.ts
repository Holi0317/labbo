import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * Starting this static oneshot waits for an authenticated PONG. With
 * RemainAfterExit, starting an already active unit does not repeat the probe.
 */
export const ready: SystemdUnitResource = {
  key: "valkey-ready.service",
  spec: {
    ssh: "athena",
    state: "running",
    preventDestroy: true,
    secretReferences: {
      adminPassword: "valkey/admin-password",
    },
    content: `[Unit]
Description=Valkey readiness check
Wants=valkey.service
After=valkey.service
Requires=valkey.service

[Service]
Type=oneshot
Environment=VALKEY_ADMIN_PASSWORD={{secret:adminPassword}}
ExecStart=/bin/sh -c 'podman exec valkey valkey-cli --no-auth-warning -a "$VALKEY_ADMIN_PASSWORD" ping | grep -qx PONG'
RemainAfterExit=yes
`,
  },
};
