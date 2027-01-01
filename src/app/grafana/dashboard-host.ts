import type { FileResource } from "../../resource/file/file.model.ts";

export const dashboardHost: FileResource = {
  key: "/etc/grafana/dashboards/host-overview.json",
  spec: {
    owner: "0",
    group: "0",
    mode: "0644",
    sourcePath: "grafana/host-overview.json",
  },
};
