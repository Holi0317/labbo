import type { PostgresRoleResource } from "../../resource/postgres/role.ts";

export const role: PostgresRoleResource = {
  key: "zitadel.role",
  spec: {
    roleName: "zitadel",
    login: true,
    inherit: false,
    secretRef: "postgres/zitadel/password",
  },
};
