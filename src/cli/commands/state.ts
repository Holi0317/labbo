import { Command } from "@commander-js/extra-typings";
import { resolveAdminUrl, type CliDependencies } from "../dependencies.ts";
import { adminUrlOption, jsonOption, parsePositional } from "../options.ts";
import { appendPath, requestJson } from "../restate.ts";
import { printJson } from "../render.ts";
import { moveState } from "../state-move.ts";

export function stateMoveCommand(dependencies: CliDependencies) {
  return new Command("mv")
    .description(
      "Move stored resource state to a new key within the same model",
    )
    .addHelpText(
      "after",
      "\nPause writes and workflow runs and drain Restate invocations first.\nExample:\n  labbo state mv PostgresDatabase grafana.database grafana",
    )
    .addOption(adminUrlOption())
    .addOption(jsonOption())
    .argument("<model>", "Model service name", parsePositional)
    .argument("<from-key>", "Existing resource key", parsePositional)
    .argument("<to-key>", "New resource key", parsePositional)
    .action(async (model, from, to, opts) => {
      const result = await moveState(
        dependencies.fetch,
        resolveAdminUrl(opts.adminUrl, dependencies.env),
        model,
        from,
        to,
      );
      if (opts.json) {
        printJson(dependencies.stdout, result);
      } else {
        dependencies.stdout(
          `Moved ${model} state from ${JSON.stringify(from)} to ${JSON.stringify(to)}.\n`,
        );
      }
    });
}

export function stateWipeCommand(dependencies: CliDependencies) {
  return new Command("wipe")
    .description(
      "Reset one virtual-object instance's KV state (targeted, per-instance)",
    )
    .addHelpText(
      "after",
      "\nExamples:\n  labbo state wipe File /etc/systemd/system/httpbin.container",
    )
    .addOption(adminUrlOption())
    .addOption(jsonOption())
    .argument(
      "<service>",
      "Virtual-object service name, e.g. File",
      parsePositional,
    )
    .argument(
      "<key>",
      "Instance (resource) key, e.g. /etc/systemd/system/httpbin.container",
      parsePositional,
    )
    .action(async (service, objectKey, opts) => {
      const result = await requestJson(
        dependencies.fetch,
        appendPath(
          resolveAdminUrl(opts.adminUrl, dependencies.env),
          `/services/${encodeURIComponent(service)}/state`,
        ),
        {
          method: "POST",
          body: { object_key: objectKey, new_state: {} },
          operation: `wiping state of ${service}/${objectKey}`,
        },
      );
      if (opts.json === true || result !== null) {
        printJson(dependencies.stdout, result);
      }
    });
}
