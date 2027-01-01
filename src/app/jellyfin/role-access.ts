import type { ZitadelRoleResource } from "../../resource/zitadel/role.model.ts";

export const accessRole: ZitadelRoleResource = {
  key: "jellyfin.role.access",
  spec: {
    apiUrl: "https://auth.holi0317.net",
    secretRef: "zitadel/admin-service-key",
    project: "Jellyfin",
    key: "access",
    displayName: "Jellyfin Access",
  },
};
