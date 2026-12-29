import type { PostgresRoleResource } from "../../resource/postgres/role.ts";

export const role: PostgresRoleResource = {
  key: "nextcloud.role",
  spec: {
    ssh: "athena",
    roleName: "nextcloud",
    login: true,
    inherit: false,
    secretRef: "postgres/nextcloud/password",
  },
};
