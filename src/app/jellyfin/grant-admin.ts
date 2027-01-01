import type { ZitadelGrantResource } from "../../resource/zitadel/grant.model.ts";

/**
 * Grant both roles: AdminRoles does not bypass the plugin's Roles check.
 */
export const adminGrant: ZitadelGrantResource = {
  key: "jellyfin.grant.admin",
  spec: {
    apiUrl: "https://auth.holi0317.net",
    secretRef: "zitadel/admin-service-key",
    user: "hollis.wu",
    project: "Jellyfin",
    roleKeys: ["admin", "access"],
  },
};
