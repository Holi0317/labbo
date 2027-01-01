import type { PostgresRoleResource } from "../../resource/postgres/role.model.ts";

export const role: PostgresRoleResource = {
  key: "grafana.role",
  spec: {
    roleName: "grafana",
    login: true,
    inherit: false,
    secretRef: "grafana/db-password",
  },
};
