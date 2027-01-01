import * as z from "zod";
import { caddyConfig } from "../../resource/caddy/config.model.ts";
import {
  caddyIngress,
  INGRESS_KEY,
} from "../../resource/caddy/ingress.model.ts";
import { file } from "../../resource/file/file.model.ts";
import { podmanSecret } from "../../resource/podman/secret.model.ts";
import { defineApp, type WorkflowScope } from "../../runtime/workflow.ts";
import { site as grafanaSite } from "../grafana/site.ts";
import { site as httpbinSite } from "../httpbin/site.ts";
import { site as jellyfinSite } from "../jellyfin/site.ts";
import { unit } from "../unit.ts";
import { site as zitadelSite } from "../zitadel/site.ts";
import { cloudflareSecret } from "./cloudflare-secret.ts";
import { configDir } from "./config-dir.ts";
import { ingressConfig } from "./config.ts";
import { container } from "./container.ts";
import { dataDir } from "./data-dir.ts";
import { containerfile, imageBuild } from "./image-build.ts";
import { network } from "./network.ts";

/** Per-attempt options for applying Caddy. */
const CaddyApplyInputSchema = z.strictObject({
  /** Restart the container after config apply, e.g. after an image change. */
  restartContainer: z.boolean(),
  /** One-time adoption of the exact legacy configuration; never set on a fresh host. */
  migrateExistingSites: z.boolean().optional(),
});

export interface RunSummary {
  digest: string;
  appliedRemoteDigest: string;
  containerRestarted: boolean;
  imageRebuilt: boolean;
}

export const appCaddy = defineApp({
  name: "AppCaddy",
  input: CaddyApplyInputSchema,
  run: async (
    scope: WorkflowScope,
    input: z.output<typeof CaddyApplyInputSchema>,
  ): Promise<RunSummary> => {
    await unit(scope, network);
    await unit(scope, dataDir);
    await scope.apply(podmanSecret, cloudflareSecret.key, {
      spec: cloudflareSecret.spec,
    });
    await unit(scope, configDir);
    await scope.apply(file, containerfile.key, { spec: containerfile.spec });
    const rebuilt = await unit(scope, imageBuild, {
      action: "restart",
      force: true,
    });

    const migrate =
      input.migrateExistingSites === true
        ? {
            sites: [
              zitadelSite.spec,
              grafanaSite.spec,
              jellyfinSite.spec,
              httpbinSite.spec,
            ],
          }
        : undefined;
    await scope.apply(caddyConfig, INGRESS_KEY, {
      spec: ingressConfig,
      migrate,
    });
    const appliedContainer = await unit(scope, container, {
      action: input.restartContainer ? "restart" : "start",
      force: input.restartContainer,
    });
    const deployment = await scope.call(caddyIngress, INGRESS_KEY, "finish");

    return {
      digest: deployment.digest,
      appliedRemoteDigest: deployment.remoteDigest,
      containerRestarted: appliedContainer.action === "restart",
      imageRebuilt: rebuilt.action === "restart",
    };
  },
});
