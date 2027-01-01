import type { PostgresDatabaseResource } from "../../resource/postgres/database.model.ts";

export const database: PostgresDatabaseResource = {
  key: "grafana.database",
  spec: {
    timeoutSeconds: 300,
    containerName: "postgres",
    database: "grafana",
    ownerRole: "grafana",
    encoding: "UTF8",
  },
};
