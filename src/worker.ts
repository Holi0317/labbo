import * as restate from "@restatedev/restate-sdk";
import { appCaddy } from "./app/caddy/workflow.ts";
import { appGrafana } from "./app/grafana/workflow.ts";
import { appHttpbin } from "./app/httpbin/workflow.ts";
import { appJellyfin } from "./app/jellyfin/workflow.ts";
import { machineBootstrap } from "./app/machine/bootstrap.ts";
import { machineStorage } from "./app/machine/storage.ts";
import { machine } from "./app/machine/workflow.ts";
import { appNextcloud } from "./app/nextcloud/workflow.ts";
import { appPostgres } from "./app/postgres/workflow.ts";
import { appValkey } from "./app/valkey/workflow.ts";
import { appVictoriaLogs } from "./app/victorialogs/workflow.ts";
import { appVictoriaMetrics } from "./app/victoriametrics/workflow.ts";
import { appZitadel } from "./app/zitadel/workflow.ts";
import { caddyConfig } from "./resource/caddy/config.model.ts";
import { caddyIngress } from "./resource/caddy/ingress.model.ts";
import { caddySite } from "./resource/caddy/site.model.ts";
import { file } from "./resource/file/file.model.ts";
import { podmanSecret } from "./resource/podman/secret.model.ts";
import { postgresDatabase } from "./resource/postgres/database.model.ts";
import { postgresRole } from "./resource/postgres/role.model.ts";
import { valkeyUser } from "./resource/valkey/user.model.ts";
import { ssh } from "./resource/ssh/ssh.model.ts";
import { aptPackages } from "./resource/apt/packages.model.ts";
import { aptRepository } from "./resource/apt/repository.model.ts";
import { systemdUnit } from "./resource/systemd/unit.model.ts";
import { zitadelGrant } from "./resource/zitadel/grant.model.ts";
import { zitadelOidcApp } from "./resource/zitadel/oidc-app.model.ts";
import { zitadelProject } from "./resource/zitadel/project.model.ts";
import { zitadelRole } from "./resource/zitadel/role.model.ts";
import { createAppServices } from "./runtime/workflow.ts";

const { app, workflowDispatch } = createAppServices([
  appCaddy,
  appGrafana,
  appHttpbin,
  appJellyfin,
  appNextcloud,
  appPostgres,
  appValkey,
  appVictoriaLogs,
  appVictoriaMetrics,
  appZitadel,
  machineBootstrap,
  machineStorage,
]);

/**
 * Restate worker endpoint for migrated apps. One kind object per resource
 * type lives under src/resource/<domain>; per-app instance specs (pure data)
 * live under src/app/<app>.
 */
void restate.serve({
  services: [
    app,
    workflowDispatch,
    caddyConfig,
    caddyIngress,
    caddySite,
    systemdUnit,
    podmanSecret,
    file,
    ssh,
    postgresRole,
    postgresDatabase,
    valkeyUser,
    zitadelProject,
    zitadelRole,
    zitadelOidcApp,
    zitadelGrant,
    aptPackages,
    aptRepository,
    machine,
  ],
  port: 9080,
});
