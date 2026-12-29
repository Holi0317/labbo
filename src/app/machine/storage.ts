import { aptPackages } from "../../resource/apt/packages.ts";
import { defineWorkflow, type WorkflowScope } from "../../runtime/workflow.ts";
import { managedFile } from "../file.ts";
import { unit } from "../unit.ts";
import { mediaMount } from "./mounts.ts";
import { storagePackages } from "./packages.ts";
import { storageboxCredentials } from "./storage-credentials.ts";

export type RunInput = Record<string, never>;

export interface RunSummary {
  packagesInstalled: string[];
  credentialsChanged: boolean;
  mediaMountChanged: boolean;
}

/**
 * Do not force a remount: it would interrupt the live CIFS session.
 */
export const machineStorage = defineWorkflow({
  name: "MachineStorage",
  run: async (scope: WorkflowScope, _input: RunInput): Promise<RunSummary> => {
    const pkgs = await scope.apply(aptPackages, storagePackages.key, {
      spec: storagePackages.spec,
    });
    const credentials = await managedFile(scope, storageboxCredentials);
    const mount = await unit(scope, mediaMount);

    return {
      packagesInstalled: pkgs.installed,
      credentialsChanged: credentials.changed,
      mediaMountChanged: mount.changed,
    };
  },
});
