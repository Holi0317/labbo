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
import { network } from "./network.ts";
import { nodeExporter } from "./node-exporter.ts";
import { scrapeConfig } from "./scrape-config.ts";

export interface RunSummary {
  scrapeConfigDigest: string;
  containerChanged: boolean;
  nodeExporterChanged: boolean;
}

export const appVictoriaMetrics = defineApp({
  name: "AppVictoriaMetrics",
  input: EmptyAppInputSchema,
  run: async (scope: WorkflowScope): Promise<RunSummary> => {
    await unit(scope, network);
    await unit(scope, dataDir);
    await unit(scope, configDir);
    const appliedScrapeConfig = await managedFile(scope, scrapeConfig);
    const appliedContainer = await unit(scope, container);
    const appliedNodeExporter = await unit(scope, nodeExporter);

    return {
      scrapeConfigDigest: appliedScrapeConfig.digest,
      containerChanged: appliedContainer.changed,
      nodeExporterChanged: appliedNodeExporter.changed,
    };
  },
});
