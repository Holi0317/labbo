import { postgresDatabase } from "../../resource/postgres/database.ts";
import { postgresRole } from "../../resource/postgres/role.ts";
import { podmanSecret } from "../../resource/podman/secret.ts";
import { defineWorkflow, type WorkflowScope } from "../../runtime/workflow.ts";
import { checkContainerHealth } from "../podman.ts";
import { unit } from "../unit.ts";
import { container } from "./container.ts";
import { database } from "./database.ts";
import { dataDir } from "./data-dir.ts";
import { network } from "./network.ts";
import { role } from "./role.ts";
import { superuserSecret } from "./superuser-secret.ts";

export type RunInput = Record<string, never>;

export interface RunSummary {
  containerChanged: boolean;
  roleChanged: boolean;
  databaseChanged: boolean;
}

/**
 * Do not force a container restart: other applications share this database.
 */
export const appPostgres = defineWorkflow({
  name: "AppPostgres",
  run: async (scope: WorkflowScope, _input: RunInput): Promise<RunSummary> => {
    await unit(scope, dataDir);
    await unit(scope, network);
    await scope.apply(podmanSecret, superuserSecret.key, {
      spec: superuserSecret.spec,
    });
    const appliedContainer = await unit(scope, container);
    await checkContainerHealth(scope, "postgres", container.spec.ssh);
    const appliedRole = await scope.apply(postgresRole, role.key, {
      spec: role.spec,
    });
    const appliedDatabase = await scope.apply(postgresDatabase, database.key, {
      spec: database.spec,
    });

    return {
      containerChanged: appliedContainer.changed,
      roleChanged: appliedRole.changed,
      databaseChanged: appliedDatabase.changed,
    };
  },
});
