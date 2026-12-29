import type { PostgresRoleResource } from "../../resource/postgres/role.ts";

export const role: PostgresRoleResource = {
  key: "postgres.role",
  spec: {
    ssh: "athena",
    roleName: "postgres",
    login: true,
    superuser: true,
    secretRef: "postgres/superuser",
  },
};
