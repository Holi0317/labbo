import type { PostgresDatabaseResource } from "../../resource/postgres/database.model.ts";

export const database: PostgresDatabaseResource = {
  key: "zitadel.database",
  spec: {
    containerName: "postgres",
    database: "zitadel",
    ownerRole: "zitadel",
    encoding: "UTF8",
  },
};
