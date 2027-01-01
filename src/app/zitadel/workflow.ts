import {
  caddyIngress,
  INGRESS_KEY,
} from "../../resource/caddy/ingress.model.ts";
import { caddySite } from "../../resource/caddy/site.model.ts";
import { postgresDatabase } from "../../resource/postgres/database.model.ts";
import { postgresRole } from "../../resource/postgres/role.model.ts";
import { podmanSecret } from "../../resource/podman/secret.model.ts";
import {
  defineApp,
  EmptyAppInputSchema,
  type WorkflowScope,
} from "../../runtime/workflow.ts";
import { unit } from "../unit.ts";
import { api } from "./api.ts";
import { database } from "./database.ts";
import { dataDir } from "./data-dir.ts";
import { login } from "./login.ts";
import { network } from "./network.ts";
import { role } from "./role.ts";
import { adminPasswordSecret, masterKeySecret } from "./secrets.ts";
import { site } from "./site.ts";

export interface RunSummary {
  roleChanged: boolean;
  databaseChanged: boolean;
  dataDirChanged: boolean;
  networkChanged: boolean;
  apiChanged: boolean;
  loginChanged: boolean;
}

export const appZitadel = defineApp({
  name: "AppZitadel",
  input: EmptyAppInputSchema,
  run: async (scope: WorkflowScope): Promise<RunSummary> => {
    await scope.call(caddyIngress, INGRESS_KEY, "requireReady");
    const appliedRole = await scope.apply(postgresRole, role.key, {
      spec: role.spec,
    });
    const appliedDatabase = await scope.apply(postgresDatabase, database.key, {
      spec: database.spec,
    });
    const appliedDataDir = await unit(scope, dataDir);
    const appliedNetwork = await unit(scope, network);
    await scope.apply(podmanSecret, masterKeySecret.key, {
      spec: masterKeySecret.spec,
    });
    await scope.apply(podmanSecret, adminPasswordSecret.key, {
      spec: adminPasswordSecret.spec,
    });
    const appliedApi = await unit(scope, api);
    const appliedLogin = await unit(scope, login);
    await scope.apply(caddySite, site.key, { spec: site.spec });

    return {
      roleChanged: appliedRole.changed,
      databaseChanged: appliedDatabase.changed,
      dataDirChanged: appliedDataDir.changed,
      networkChanged: appliedNetwork.changed,
      apiChanged: appliedApi.changed,
      loginChanged: appliedLogin.changed,
    };
  },
});
