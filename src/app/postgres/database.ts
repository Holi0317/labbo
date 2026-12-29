import type { PostgresDatabaseResource } from "../../resource/postgres/database.ts";

/**
 * The default postgres database is created by initdb and cannot be
 * removed through PostgresDatabase.
 */
export const database: PostgresDatabaseResource = {
  key: "postgres.database",
  spec: {
    ssh: "athena",
    containerName: "postgres",
    database: "postgres",
    ownerRole: "postgres",
    encoding: "UTF8",
  },
};
