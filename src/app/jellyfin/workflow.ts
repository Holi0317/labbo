import {
  caddyIngress,
  INGRESS_KEY,
} from "../../resource/caddy/ingress.model.ts";
import { caddySite } from "../../resource/caddy/site.model.ts";
import { podmanSecret } from "../../resource/podman/secret.model.ts";
import { zitadelGrant } from "../../resource/zitadel/grant.model.ts";
import { zitadelOidcApp } from "../../resource/zitadel/oidc-app.model.ts";
import { zitadelProject } from "../../resource/zitadel/project.model.ts";
import { zitadelRole } from "../../resource/zitadel/role.model.ts";
import {
  defineApp,
  EmptyAppInputSchema,
  type WorkflowScope,
} from "../../runtime/workflow.ts";
import { unit } from "../unit.ts";
import { container } from "./container.ts";
import { dataDir } from "./data-dir.ts";
import { adminGrant } from "./grant-admin.ts";
import { metricsEnable } from "./metrics-enable.ts";
import { oidcApp } from "./oidc-app.ts";
import { oidcSecret } from "./oidc-secret.ts";
import { project } from "./project.ts";
import { accessRole } from "./role-access.ts";
import { adminRole } from "./role-admin.ts";
import { site } from "./site.ts";

export interface RunSummary {
  oidcClientId: string;
  containerChanged: boolean;
}

/**
 * Do not force a restart on apply: it would interrupt active streams.
 */
export const appJellyfin = defineApp({
  name: "AppJellyfin",
  input: EmptyAppInputSchema,
  run: async (scope: WorkflowScope): Promise<RunSummary> => {
    await scope.call(caddyIngress, INGRESS_KEY, "requireReady");
    await scope.apply(zitadelProject, project.key, {
      spec: project.spec,
    });
    await scope.apply(zitadelRole, adminRole.key, {
      spec: adminRole.spec,
    });
    await scope.apply(zitadelRole, accessRole.key, {
      spec: accessRole.spec,
    });
    const oidc = await scope.apply(zitadelOidcApp, oidcApp.key, {
      spec: oidcApp.spec,
    });
    await scope.apply(zitadelGrant, adminGrant.key, {
      spec: adminGrant.spec,
    });

    await unit(scope, dataDir);
    await unit(scope, metricsEnable);
    await scope.apply(podmanSecret, oidcSecret.key, {
      spec: oidcSecret.spec,
    });
    const appliedContainer = await unit(scope, container(oidc.clientId));
    await scope.apply(caddySite, site.key, { spec: site.spec });

    return {
      oidcClientId: oidc.clientId,
      containerChanged: appliedContainer.changed,
    };
  },
});
