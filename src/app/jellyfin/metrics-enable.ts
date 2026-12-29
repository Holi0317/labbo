import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

/**
 * Order the edit before Jellyfin without making it a requirement. On first
 * boot Jellyfin must be able to start to create system.xml.
 */
export const metricsEnable: SystemdUnitResource = {
  key: "jellyfin-metrics-enable.service",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Enable Jellyfin Prometheus metrics in system.xml
RequiresMountsFor=/srv/persistent/jellyfin
Before=jellyfin.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'f=/srv/persistent/jellyfin/config/config/system.xml; if grep -q "<EnableMetrics>" "$f"; then sed -i "s|<EnableMetrics>[^<]*</EnableMetrics>|<EnableMetrics>true</EnableMetrics>|g" "$f"; else sed -i "s|</Configuration>|<EnableMetrics>true</EnableMetrics>\\n</Configuration>|" "$f"; fi'
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
`,
  },
};
