import {
  caddyIngress,
  INGRESS_KEY,
} from "../../resource/caddy/ingress.model.ts";
import { caddySite } from "../../resource/caddy/site.model.ts";
import {
  defineApp,
  EmptyAppInputSchema,
  type WorkflowScope,
} from "../../runtime/workflow.ts";
import { unit } from "../unit.ts";
import { container } from "./container.ts";
import { site } from "./site.ts";

export interface RunSummary {
  digest: string;
  appliedRemoteDigest: string;
  containerChanged: boolean;
  siteChanged: boolean;
}

export const appHttpbin = defineApp({
  name: "AppHttpbin",
  input: EmptyAppInputSchema,
  run: async (scope: WorkflowScope): Promise<RunSummary> => {
    await scope.call(caddyIngress, INGRESS_KEY, "requireReady");
    const appliedContainer = await unit(scope, container);
    const deployment = await scope.apply(caddySite, site.key, {
      spec: site.spec,
    });
    return {
      digest: deployment.digest,
      appliedRemoteDigest: deployment.remoteDigest,
      containerChanged: appliedContainer.changed,
      siteChanged: deployment.changed,
    };
  },
});
