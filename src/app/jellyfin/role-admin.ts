import type { ZitadelRoleResource } from "../../resource/zitadel/role.model.ts";

export const adminRole: ZitadelRoleResource = {
  key: "jellyfin.role.admin",
  spec: {
    apiUrl: "https://auth.holi0317.net",
    secretRef: "zitadel/admin-service-key",
    project: "Jellyfin",
    key: "admin",
    displayName: "Jellyfin Admin",
  },
};
