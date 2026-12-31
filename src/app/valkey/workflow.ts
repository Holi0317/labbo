import { valkeyUser } from "../../resource/valkey/user.ts";
import {
  defineApp,
  EmptyAppInputSchema,
  type WorkflowScope,
} from "../../runtime/workflow.ts";
import { checkContainerHealth } from "../podman.ts";
import { unit } from "../unit.ts";
import { container } from "./container.ts";
import { dataDir } from "./data-dir.ts";
import { network } from "./network.ts";
import { user } from "./user.ts";

export interface RunSummary {
  containerChanged: boolean;
  userChanged: boolean;
}

export const appValkey = defineApp({
  name: "AppValkey",
  input: EmptyAppInputSchema,
  run: async (scope: WorkflowScope): Promise<RunSummary> => {
    await unit(scope, dataDir);
    await unit(scope, network);
    const appliedContainer = await unit(scope, container);
    await checkContainerHealth(scope, "valkey", container.spec.ssh);
    const appliedUser = await scope.apply(valkeyUser, user.key, {
      spec: user.spec,
    });
    return {
      containerChanged: appliedContainer.changed,
      userChanged: appliedUser.changed,
    };
  },
});
