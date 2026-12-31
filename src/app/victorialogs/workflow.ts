import {
  defineApp,
  EmptyAppInputSchema,
  type WorkflowScope,
} from "../../runtime/workflow.ts";
import { managedFile } from "../file.ts";
import { unit } from "../unit.ts";
import { configDir } from "./config-dir.ts";
import { container } from "./container.ts";
import { dataDir } from "./data-dir.ts";
import { logShipper } from "./log-shipper.ts";
import { vectorConfig } from "./vector-config.ts";

export interface RunSummary {
  vectorConfigDigest: string;
  containerChanged: boolean;
  logShipperChanged: boolean;
}

/**
 * Both containers require the metrics network managed by AppVictoriaMetrics.
 */
export const appVictoriaLogs = defineApp({
  name: "AppVictoriaLogs",
  input: EmptyAppInputSchema,
  run: async (scope: WorkflowScope): Promise<RunSummary> => {
    await unit(scope, dataDir);
    await unit(scope, configDir);
    const appliedVectorConfig = await managedFile(scope, vectorConfig);
    const appliedContainer = await unit(scope, container);
    const appliedLogShipper = await unit(scope, logShipper);

    return {
      vectorConfigDigest: appliedVectorConfig.digest,
      containerChanged: appliedContainer.changed,
      logShipperChanged: appliedLogShipper.changed,
    };
  },
});
