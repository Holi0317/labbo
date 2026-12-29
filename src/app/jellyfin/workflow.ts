import { caddyIngress, INGRESS_KEY } from "../../resource/caddy/config.ts";
import { caddySite } from "../../resource/caddy/site.ts";
import { podmanSecret } from "../../resource/podman/secret.ts";
import { zitadelGrant } from "../../resource/zitadel/grant.ts";
import { zitadelOidcApp } from "../../resource/zitadel/oidc-app.ts";
import { zitadelProject } from "../../resource/zitadel/project.ts";
import { zitadelRole } from "../../resource/zitadel/role.ts";
import { defineWorkflow, type WorkflowScope } from "../../runtime/workflow.ts";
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

export type RunInput = Record<string, never>;

export interface RunSummary {
  oidcClientId: string;
  containerChanged: boolean;
}

/**
 * Do not force a restart on apply: it would interrupt active streams.
 */
export const appJellyfin = defineWorkflow({
  name: "AppJellyfin",
  run: async (scope: WorkflowScope, _input: RunInput): Promise<RunSummary> => {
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
