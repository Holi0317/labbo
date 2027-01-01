import type { PostgresRoleResource } from "../../resource/postgres/role.model.ts";

export const role: PostgresRoleResource = {
  key: "postgres.role",
  spec: {
    roleName: "postgres",
    login: true,
    superuser: true,
    secretRef: "postgres/superuser",
  },
};
