import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import { resolveIngressUrl, type CliDependencies } from "../dependencies.ts";
import { readInput } from "../input.ts";
import {
  inputFileOption,
  inputOption,
  ingressUrlOption,
  parsePositional,
} from "../options.ts";
import { invoke } from "../restate.ts";
import { printJson } from "../render.ts";

export function workflowCommand(
  dependencies: CliDependencies,
  parent: Command,
) {
  const workflow = new Command("workflow")
    .copyInheritedSettings(parent)
    .enablePositionalOptions()
    .description(
      "Run Machine or apply and manage resources owned by keyed apps",
    )
    .addHelpText(
      "after",
      "\nExamples:\n  labbo workflow apply AppCaddy caddy-deploy-20261016 --input '{\"restartContainer\":false}'\n  labbo workflow status AppCaddy",
    )
    .addOption(inputOption())
    .addOption(inputFileOption())
    .addOption(ingressUrlOption())
    .option("--send", "Submit asynchronously (default for the run handler)")
    .option("--wait", "Wait for completion (request/response)")
    .argument(
      "<workflow>",
      "Workflow service name, e.g. Machine",
      parsePositional,
    )
    .argument("<key>", "Single-use workflow ID", parsePositional)
    .argument("[handler]", "Handler name", parsePositional, "run")
    .action(async (workflow, key, handler, opts) => {
      if (opts.send === true && opts.wait === true) {
        throw new Error("--send and --wait are mutually exclusive");
      }
      const input = await readInput(opts, dependencies);
      const send = opts.send ?? (!opts.wait && handler === "run");
      const result = await invoke(
        dependencies.fetch,
        resolveIngressUrl(opts.ingressUrl, dependencies.env),
        send ? "send" : "call",
        [workflow, key, handler],
        input,
      );
      printJson(dependencies.stdout, result);
    });

  workflow.addCommand(
    new Command("apply")
      .copyInheritedSettings(workflow)
      .description(
        "Apply an app (reuse the attempt ID only to retry submission)",
      )
      .addOption(inputOption())
      .addOption(inputFileOption())
      .addOption(ingressUrlOption())
      .option("--send", "Submit asynchronously (default)")
      .option("--wait", "Wait for completion (request/response)")
      .argument("<app>", "App owner key, e.g. AppCaddy", parsePositional)
      .argument(
        "<attempt>",
        "Unique ID for this apply attempt",
        parsePositional,
      )
      .action(async (app, attempt, opts) => {
        const options = { ...workflow.opts(), ...opts };
        if (options.send && options.wait) {
          throw new Error("--send and --wait are mutually exclusive");
        }
        const input = await readInput(options, dependencies);
        const result = await invoke(
          dependencies.fetch,
          resolveIngressUrl(options.ingressUrl, dependencies.env),
          options.wait ? "call" : "send",
          ["App", app, "apply"],
          { runId: attempt, input },
          encodeURIComponent(attempt),
        );
        printJson(dependencies.stdout, result);
      }),
  );

  type Operation = "status" | "prune" | "destroy" | "forget";

  function ownerCommand(operation: Operation, description: string) {
    return new Command(operation)
      .copyInheritedSettings(workflow)
      .description(description)
      .addOption(ingressUrlOption())
      .argument("<owner>", "Exact owner key", parsePositional);
  }

  async function callOwner(
    operation: Operation,
    name: string,
    ingressUrl: string | undefined,
    input: object,
  ) {
    for (const [key, option] of [
      ["input", "--input"],
      ["inputFile", "--input-file"],
      ["send", "--send"],
      ["wait", "--wait"],
    ] as const) {
      if (workflow.opts()[key] !== undefined) {
        throw new Error(`Unknown option '${option}' for workflow ${operation}`);
      }
    }
    const result = await invoke(
      dependencies.fetch,
      resolveIngressUrl(
        ingressUrl ?? workflow.opts().ingressUrl,
        dependencies.env,
      ),
      "call",
      ["App", name, operation],
      input,
    );
    printJson(dependencies.stdout, result);
  }

  workflow.addCommand(
    ownerCommand("status", "Show ownership status and generation").action(
      (name, opts) => callOwner("status", name, opts.ingressUrl, {}),
    ),
  );
  workflow.addCommand(
    ownerCommand("prune", "Prune pending resources at the reviewed generation")
      .requiredOption(
        "--generation <n>",
        "Generation from status",
        parseGeneration,
      )
      .action((name, opts) =>
        callOwner("prune", name, opts.ingressUrl, {
          generation: opts.generation,
        }),
      ),
  );
  workflow.addCommand(
    ownerCommand(
      "destroy",
      "Retire all owned resources at the reviewed generation",
    )
      .requiredOption(
        "--generation <n>",
        "Generation from status",
        parseGeneration,
      )
      .requiredOption(
        "--confirm <owner>",
        "Exact owner key to confirm retirement",
      )
      .action((name, opts) => {
        if (opts.confirm !== name) {
          throw new Error("--confirm must exactly match the owner key");
        }
        return callOwner("destroy", name, opts.ingressUrl, {
          generation: opts.generation,
          confirm: opts.confirm,
        });
      }),
  );
  workflow.addCommand(
    ownerCommand(
      "forget",
      "Relinquish a tracked resource without removing the artifact",
    )
      .argument("<model>", "Exact resource model name", parsePositional)
      .argument("<key>", "Exact resource key", parsePositional)
      .requiredOption(
        "--generation <n>",
        "Generation from status",
        parseGeneration,
      )
      .requiredOption(
        "--reason <text>",
        "Audit reason for retaining the artifact",
      )
      .action((name, model, key, opts) => {
        const reason = opts.reason.trim();
        if (reason.length === 0 || reason.length > 500) {
          throw new Error("--reason must contain 1–500 characters");
        }
        return callOwner("forget", name, opts.ingressUrl, {
          generation: opts.generation,
          model,
          key,
          reason,
        });
      }),
  );
  return workflow;
}

function parseGeneration(value: string): number {
  const generation = Number(value);
  if (!value || /\D/.test(value) || !Number.isSafeInteger(generation)) {
    throw new InvalidArgumentError("Expected a nonnegative safe integer");
  }
  return generation;
}
