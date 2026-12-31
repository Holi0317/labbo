import * as restate from "@restatedev/restate-sdk";
import { appCaddy } from "../caddy/workflow.ts";
import { appGrafana } from "../grafana/workflow.ts";
import { appJellyfin } from "../jellyfin/workflow.ts";
import { appNextcloud } from "../nextcloud/workflow.ts";
import { appPostgres } from "../postgres/workflow.ts";
import { appValkey } from "../valkey/workflow.ts";
import { appVictoriaLogs } from "../victorialogs/workflow.ts";
import { appVictoriaMetrics } from "../victoriametrics/workflow.ts";
import { appZitadel } from "../zitadel/workflow.ts";
import { machineBootstrap } from "./bootstrap.ts";
import { machineStorage } from "./storage.ts";

export interface RunInput {
  /**
   * Use a fresh ID for each run. Child apply attempt IDs derive from it.
   */
  runId: string;
}

/**
 * Inspect child invocations for per-resource results. Each parallel group
 * finishes before the next group starts.
 */
export const machine = restate.workflow({
  name: "Machine",
  handlers: {
    run: async (ctx: restate.WorkflowContext, input: RunInput) => {
      const id = (child: string) => `${input.runId}/${child}`;
      await machineBootstrap.apply(ctx, id("bootstrap"), {});

      await restate.RestatePromise.all([
        machineStorage.apply(ctx, id("storage"), {}),
        appCaddy.apply(ctx, id("caddy"), {
          restartContainer: false,
        }),
        appPostgres.apply(ctx, id("postgres"), {}),
        appValkey.apply(ctx, id("valkey"), {}),
        appVictoriaMetrics.apply(ctx, id("victoriametrics"), {}),
      ]);

      await restate.RestatePromise.all([
        appZitadel.apply(ctx, id("zitadel"), {}),
        appVictoriaLogs.apply(ctx, id("victorialogs"), {}),
        appNextcloud.apply(ctx, id("nextcloud"), {}),
        appJellyfin.apply(ctx, id("jellyfin"), {}),
      ]);

      await appGrafana.apply(ctx, id("grafana"), {});
    },
  },
});
