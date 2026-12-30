import { TerminalError } from "@restatedev/restate-sdk";
import { expect, it, vi } from "vitest";
import { assertOk, type SshStepInput } from "../resource/ssh/step.ts";
import type { defineWorkflow, WorkflowScope } from "../runtime/workflow.ts";
import { appPostgres } from "./postgres/workflow.ts";
import { appValkey } from "./valkey/workflow.ts";

type WorkflowDefinition = Parameters<typeof defineWorkflow>[0];

const workflows = vi.hoisted(() => new Map<string, WorkflowDefinition>());

vi.mock("../runtime/workflow.ts", async (importOriginal) => {
  const runtime = await importOriginal<{
    defineWorkflow: typeof defineWorkflow;
  }>();
  return {
    ...runtime,
    defineWorkflow(definition: WorkflowDefinition) {
      workflows.set(definition.name, definition);
      return runtime.defineWorkflow(definition);
    },
  };
});

it.each([
  [appPostgres.name, "postgres", ["PostgresRole", "PostgresDatabase"]],
  [appValkey.name, "valkey", ["ValkeyUser"]],
])("%s gates repeated runs", async (name, container, resources) => {
  const workflow = workflows.get(name)!;
  const events: string[] = [];
  let exitCode = 0;
  const scope = {
    apply: async (
      model: { name: string },
      key: string,
      input: { action?: string },
    ) => {
      if (key === `${container}.container` && input.action === "restart") {
        throw new Error("readiness must not restart the backing container");
      }
      if (resources.includes(model.name)) {
        events.push(model.name);
      }
      return { changed: false };
    },
    ssh: () => ({
      exec: async ({ run, okExitCodes }: SshStepInput) => {
        expect(run.argv).toEqual(["podman", "healthcheck", "run", container]);
        events.push("healthcheck");
        const result = { exitCode, stdout: "", stderr: "" };
        assertOk("podman", result, okExitCodes);
        return result;
      },
    }),
  } as unknown as WorkflowScope;

  await workflow.run(scope, {});
  expect(events).toEqual(["healthcheck", ...resources]);

  for (exitCode of [1, 125]) {
    events.length = 0;
    const result = workflow.run(scope, {});
    await expect(result).rejects.toBeInstanceOf(TerminalError);
    expect(events).toEqual(["healthcheck"]);
  }
});
