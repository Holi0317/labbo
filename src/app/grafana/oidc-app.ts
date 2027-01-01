import type { ZitadelOidcAppResource } from "../../resource/zitadel/oidc-app.model.ts";

export const oidcApp: ZitadelOidcAppResource = {
  key: "grafana.oidc-app",
  spec: {
    apiUrl: "https://auth.holi0317.net",
    secretRef: "zitadel/admin-service-key",
    project: "Grafana",
    name: "grafana",
    appType: "web",
    authMethod: "none",
    redirectUris: ["https://grafana.tail351aa.ts.net/login/generic_oauth"],
    postLogoutUris: [],
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    accessTokenType: "bearer",
    devMode: false,
  },
};
