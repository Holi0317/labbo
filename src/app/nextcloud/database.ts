import type { PostgresDatabaseResource } from "../../resource/postgres/database.ts";

export const database: PostgresDatabaseResource = {
  key: "nextcloud.database",
  spec: {
    ssh: "athena",
    containerName: "postgres",
    database: "nextcloud",
    ownerRole: "nextcloud",
    encoding: "UTF8",
  },
};
