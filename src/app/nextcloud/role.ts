import type { PostgresRoleResource } from "../../resource/postgres/role.model.ts";

export const role: PostgresRoleResource = {
  key: "nextcloud.role",
  spec: {
    roleName: "nextcloud",
    login: true,
    inherit: false,
    secretRef: "postgres/nextcloud/password",
  },
};
