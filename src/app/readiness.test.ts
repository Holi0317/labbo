import { TerminalError } from "@restatedev/restate-sdk";
import { expect, it } from "vitest";
import { assertOk, type SshStepInput } from "../resource/ssh/step.ts";
import type { WorkflowScope } from "../runtime/workflow.ts";
import { appPostgres } from "./postgres/workflow.ts";
import { appValkey } from "./valkey/workflow.ts";

it.each([
  {
    app: appPostgres,
    container: "postgres",
    resources: ["PostgresRole", "PostgresDatabase"],
  },
  { app: appValkey, container: "valkey", resources: ["ValkeyUser"] },
])("$app.name gates repeated runs", async ({ app, container, resources }) => {
  const events: string[] = [];
  let exitCode = 0;
  const target = {
    exec: async ({ run, okExitCodes }: SshStepInput) => {
      expect(run.argv).toEqual(["podman", "healthcheck", "run", container]);
      events.push("healthcheck");
      const result = { exitCode, stdout: "", stderr: "" };
      assertOk("podman", result, okExitCodes);
      return result;
    },
  };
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
    ssh: (...args: []) => {
      expect(args).toEqual([]);
      return target;
    },
  } as unknown as WorkflowScope;

  await app.run(scope, {});
  expect(events).toEqual(["healthcheck", ...resources]);

  for (exitCode of [1, 125]) {
    events.length = 0;
    const result = app.run(scope, {});
    await expect(result).rejects.toBeInstanceOf(TerminalError);
    expect(events).toEqual(["healthcheck"]);
  }
});
