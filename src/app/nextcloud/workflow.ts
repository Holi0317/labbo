import { podmanSecret } from "../../resource/podman/secret.ts";
import { postgresDatabase } from "../../resource/postgres/database.ts";
import { postgresRole } from "../../resource/postgres/role.ts";
import { defineWorkflow, type WorkflowScope } from "../../runtime/workflow.ts";
import { database } from "./database.ts";
import { dbSecret } from "./db-secret.ts";
import { role } from "./role.ts";

export type RunInput = Record<string, never>;

export interface RunSummary {
  roleChanged: boolean;
  databaseChanged: boolean;
  secretId: string;
}

/**
 * Provision only the database login, database and Podman secret. This
 * workflow does not deploy a Nextcloud container, storage or ingress.
 */
export const appNextcloud = defineWorkflow({
  name: "AppNextcloud",
  run: async (scope: WorkflowScope, _input: RunInput): Promise<RunSummary> => {
    const appliedRole = await scope.apply(postgresRole, role.key, {
      spec: role.spec,
    });
    const appliedDatabase = await scope.apply(postgresDatabase, database.key, {
      spec: database.spec,
    });
    const appliedSecret = await scope.apply(podmanSecret, dbSecret.key, {
      spec: dbSecret.spec,
    });

    return {
      roleChanged: appliedRole.changed,
      databaseChanged: appliedDatabase.changed,
      secretId: appliedSecret.secretId,
    };
  },
});
