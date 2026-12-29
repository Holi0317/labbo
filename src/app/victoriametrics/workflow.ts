import { defineWorkflow, type WorkflowScope } from "../../runtime/workflow.ts";
import { managedFile } from "../file.ts";
import { unit } from "../unit.ts";
import { configDir } from "./config-dir.ts";
import { container } from "./container.ts";
import { dataDir } from "./data-dir.ts";
import { network } from "./network.ts";
import { nodeExporter } from "./node-exporter.ts";
import { scrapeConfig } from "./scrape-config.ts";

export type RunInput = Record<string, never>;

export interface RunSummary {
  scrapeConfigDigest: string;
  containerChanged: boolean;
  nodeExporterChanged: boolean;
}

export const appVictoriaMetrics = defineWorkflow({
  name: "AppVictoriaMetrics",
  run: async (scope: WorkflowScope, _input: RunInput): Promise<RunSummary> => {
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
