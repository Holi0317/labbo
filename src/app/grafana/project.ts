import type { ZitadelProjectResource } from "../../resource/zitadel/project.model.ts";

export const project: ZitadelProjectResource = {
  key: "grafana.project",
  spec: {
    apiUrl: "https://auth.holi0317.net",
    secretRef: "zitadel/admin-service-key",
    name: "Grafana",
    roleAssertion: true,
    roleCheck: true,
  },
};
