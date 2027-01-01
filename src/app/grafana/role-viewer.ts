import type { ZitadelRoleResource } from "../../resource/zitadel/role.model.ts";

export const viewerRole: ZitadelRoleResource = {
  key: "grafana.role.viewer",
  spec: {
    apiUrl: "https://auth.holi0317.net",
    secretRef: "zitadel/admin-service-key",
    project: "Grafana",
    key: "viewer",
    displayName: "Grafana Viewer",
  },
};
