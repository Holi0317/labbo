import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createServer as http2Server } from "node:http2";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import * as restate from "@restatedev/restate-sdk";
import { it } from "vitest";
import * as z from "zod";
import { runCli } from "../cli/index.ts";
import { queryRows, sqlLiteral } from "../cli/restate.ts";
import { defineModel } from "./model.ts";
import {
  createAppServices,
  defineApp,
  type WorkflowOwnerStatus,
} from "./workflow.ts";

/** Resource selection for a disposable app attempt. */
const SelectionSchema = z.strictObject({
  keys: z.array(z.string()),
  fail: z.boolean().optional(),
  drift: z.boolean().optional(),
  target: z.string().optional(),
});
type Selection = z.input<typeof SelectionSchema>;

it("runs versioned cleanup against disposable files on real Restate", async ({
  expect,
}) => {
  const root = await mkdtemp(join(tmpdir(), "labbo-workflow-"));
  const identity = async (key: string) => {
    try {
      const { ino, birthtimeNs } = await stat(join(root, key), {
        bigint: true,
      });
      return `${ino}:${birthtimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  };
  let loseRemovalConfirmation = true;
  const unlinkReached = Promise.withResolvers<void>();
  const slowApplyStarted = Promise.withResolvers<void>();
  const releaseSlowApply = Promise.withResolvers<void>();
  const fixture = defineModel({
    name: "DisposableFile",
    keySchema: z.string().transform((name) => ({ name })),
    spec: z.strictObject({
      protected: z.boolean(),
      drift: z.boolean(),
      target: z.string(),
    }),
    snapshotSpec: () => ({}),
    refresh: {
      handler: async ({ ctx, key, spec }) => ({
        converged: !spec.drift,
        observed: await ctx.run("stat", () => identity(key.name)),
      }),
    },
    apply: {
      handler: ({ ctx, key: { name: key }, createOnly }) =>
        ctx.run("create-file", async () => {
          if (key === "slow") {
            slowApplyStarted.resolve();
            await releaseSlowApply.promise;
          }
          const before = await identity(key);
          if (createOnly && before !== null) {
            throw new restate.TerminalError("retained file still exists");
          }
          if (before !== null) {
            return { id: before, created: false };
          }
          await writeFile(join(root, key), key, { flag: "wx" });
          return { id: (await identity(key))!, created: true };
        }),
    },
    ownership: {
      target: (spec) => spec.target,
      checkHandoffAbsent: async (ctx, _spec, key) =>
        (await ctx.run("check-handoff", () => identity(key.name))) === null,
      protect: (spec) => spec.protected,
      destroySpec: z.string(),
      bind: ({ applied, refreshed, previous }) =>
        applied.id === refreshed.observed &&
        (applied.created ||
          (previous.kind === "owned" && applied.id === previous.destroySpec))
          ? { kind: "owned", destroySpec: applied.id }
          : { kind: "unknown" },
      check: async ({ ctx, key: { name: key }, destroySpec }) => {
        if (
          (await ctx.run("check-file", () => identity(key))) !== destroySpec
        ) {
          throw new restate.TerminalError("identity changed");
        }
      },
      destroy: async ({ ctx, key: { name: key }, spec }) => {
        const result = await ctx.run("unlink-file", async () => {
          const live = await identity(key);
          if (live === null) {
            return { outcome: "alreadyAbsent" as const };
          }
          if (live !== spec) {
            return { outcome: "blocked" as const, reason: "identity changed" };
          }
          await unlink(join(root, key));
          if (key === "b" && loseRemovalConfirmation) {
            loseRemovalConfirmation = false;
            throw new restate.TerminalError("lost removal confirmation");
          }
          if ((await identity(key)) !== null) {
            throw new Error("file survived unlink");
          }
          return { outcome: "removed" as const };
        });
        if (key === "interrupted" && result.outcome === "removed") {
          unlinkReached.resolve();
          await ctx.sleep(60_000, "hold-before-retirement-receipt");
        }
        return result;
      },
    },
  });
  const applySelection = (name: string, adoptFrom?: string[]) =>
    defineApp({
      name,
      adoptFrom,
      input: SelectionSchema,
      run: async (scope, input) => {
        await restate.RestatePromise.all(
          input.keys.map((key) =>
            scope.apply(fixture, key, {
              spec: {
                protected: key === "protected",
                drift: input.drift ?? false,
                target: input.target ?? "disposable-temp-directory",
              },
            }),
          ),
        );
        if (input.fail) {
          throw new restate.TerminalError("intentional fixture failure");
        }
        return { selected: input.keys.length };
      },
    });
  const child = applySelection("DisposableChild", ["DisposableDestination"]);
  const parent = applySelection("DisposableParent");
  const destination = applySelection("DisposableDestination", [
    "DisposableParent",
    "DisposableChild",
  ]);
  const retiredDefinition = applySelection("DisposableRetired");
  const { app, workflowDispatch } = createAppServices([
    child,
    parent,
    destination,
  ]);
  const orchestrator = restate.workflow({
    name: "DisposableOrchestrator",
    handlers: {
      run: async (ctx: restate.WorkflowContext) => {
        await child.apply(ctx, `${ctx.key}-child`, { keys: ["child"] });
        await parent.apply(ctx, `${ctx.key}-parent`, { keys: ["a", "b", "a"] });
        return {};
      },
      seedRetired: restate.handlers.workflow.shared(
        async (ctx: restate.WorkflowSharedContext) => {
          const entry = async (key: string) => {
            const { claim } = await ctx
              .objectClient(fixture, key)
              .applyManaged({
                owner: "DisposableRetired",
                expectedVersion: null,
                input: {
                  spec: { protected: false, drift: false, target: "retired" },
                },
              });
            return { model: fixture.name, key, claim };
          };
          const pending = [await entry("retired-prune")];
          const active = [
            await entry("retired-keep"),
            await entry("retired-destroy"),
          ];
          return {
            generation: 12,
            active,
            pending,
            attempted: [],
            incompleteRun: null,
          };
        },
      ),
    },
  });
  const endpoint = http2Server(
    restate.createEndpointHandler({
      services: [app, workflowDispatch, fixture, orchestrator],
    }),
  );
  const reservations = Array.from({ length: 3 }, () => createServer());
  let server: ReturnType<typeof spawn> | undefined;
  let output = "";
  try {
    for (const listener of [endpoint, ...reservations]) {
      listener.listen(0, "127.0.0.1");
      await once(listener, "listening");
    }
    const workerPort = (endpoint.address() as AddressInfo).port;
    const [admin, ingress, cluster] = reservations.map(
      (listener) => (listener.address() as AddressInfo).port,
    );
    await Promise.all(
      reservations.map(
        (listener) =>
          new Promise<void>((resolve) => listener.close(() => resolve())),
      ),
    );
    const binary = fileURLToPath(
      new URL("../../node_modules/.bin/restate-server", import.meta.url),
    );
    server = spawn(
      binary,
      [
        "--no-logo",
        "--listen-mode",
        "tcp",
        "--base-dir",
        join(root, "restated"),
        "--bind-address",
        `127.0.0.1:${cluster}`,
      ],
      {
        env: {
          ...process.env,
          RESTATE_ADMIN__BIND_ADDRESS: `127.0.0.1:${admin}`,
          RESTATE_INGRESS__BIND_ADDRESS: `127.0.0.1:${ingress}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    server.stdout?.on("data", (data: Buffer) => {
      output += data.toString();
    });
    server.stderr?.on("data", (data: Buffer) => {
      output += data.toString();
    });
    server.on("error", (error) => {
      output += String(error);
    });
    const adminUrl = `http://127.0.0.1:${admin}`;
    const request = async (
      port: number,
      path: string,
      input: unknown,
      headers?: Record<string, string>,
    ) =>
      fetch(`http://127.0.0.1:${port}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(4000),
      });
    for (let attempt = 0; ; attempt++) {
      const ready = await fetch(`${adminUrl}/health`, {
        signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      if (ready?.ok) {
        break;
      }
      if (attempt === 40 || server.exitCode !== null) {
        throw new Error(`Restate did not start:\n${output}`);
      }
      await delay(50);
    }
    const registered = await request(admin, "deployments", {
      uri: `http://127.0.0.1:${workerPort}/`,
    });
    if (!registered.ok) {
      throw new Error(
        `fixture registration failed: ${await registered.text()}\n${output}`,
      );
    }
    async function call<T>(
      path: string,
      input: unknown = {},
      headers?: Record<string, string>,
    ): Promise<T> {
      const response = await request(ingress, path, input, headers);
      if (!response.ok) {
        throw new Error(`${path}: ${await response.text()}`);
      }
      return (await response.json()) as T;
    }
    async function cli(...args: string[]) {
      let stdout = "";
      let stderr = "";
      const code = await runCli(args, {
        env: {
          LABBO_ADMIN_URL: adminUrl,
          LABBO_INGRESS_URL: `http://127.0.0.1:${ingress}`,
        },
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
      });
      if (code !== 0) {
        throw new Error(stderr);
      }
      return stdout ? (JSON.parse(stdout) as unknown) : null;
    }
    const owner = "App/DisposableParent";
    const status = () => call<WorkflowOwnerStatus>(`${owner}/status`);
    const apply = (owner: string, runId: string, input: Selection) =>
      call<{ ownership: WorkflowOwnerStatus }>(
        `${owner}/apply`,
        { runId, input },
        { "Idempotency-Key": runId },
      );
    const run = (id: string, input: Selection) => apply(owner, id, input);
    await call("DisposableOrchestrator/first/run");
    const first = await status();
    expect(first.active.map(({ key }) => key)).toEqual(["a", "b"]);
    await expect(
      call(`${owner}/apply`, { runId: "invalid", input: { keys: [1] } }),
    ).rejects.toThrow(/invalid input for DisposableParent/);
    expect(await status()).toEqual(first);
    expect(
      await cli(
        "workflow",
        "apply",
        "DisposableParent",
        "first-parent",
        "--wait",
        "--input",
        '{"keys":[]}',
      ),
    ).toMatchObject({ ownership: first });
    expect(await status()).toEqual(first);
    await run("second", { keys: ["a"] });
    const missing = await status();
    expect(missing.pending.map(({ key }) => key)).toEqual(["b"]);
    expect(await identity("b")).not.toBeNull();
    await run("restore", { keys: ["a", "b", "protected"] });
    expect((await status()).pending).toEqual([]);
    await expect(
      call(`${owner}/prune`, { generation: missing.generation }),
    ).rejects.toThrow(/stale workflow generation/);
    expect(await identity("b")).not.toBeNull();
    await expect(run("failed", { keys: ["new"], fail: true })).rejects.toThrow(
      /intentional fixture failure/,
    );
    const failed = await status();
    expect(failed.provisional).toContainEqual({
      model: "DisposableFile",
      key: "new",
    });
    await expect(
      cli("state", "mv", fixture.name, "a", "new-a"),
    ).rejects.toThrow(/unfinished workflow operation/);
    await expect(
      call(`${owner}/prune`, { generation: failed.generation }),
    ).rejects.toThrow(/incomplete workflow run/);
    await run("drift", { keys: ["a"], drift: true });
    expect((await status()).incompleteRun).toBe("drift");
    await run("final", { keys: ["a", "protected"] });
    const before = await status();
    expect(before.pending.map(({ key }) => key)).toEqual(["new", "b"]);
    const stopped = await call<
      WorkflowOwnerStatus & { completed: Array<{ key: string }> }
    >(`${owner}/prune`, { generation: before.generation });
    expect(stopped.completed.map(({ key }) => key)).toEqual(["new"]);
    expect(stopped).toMatchObject({
      pending: [{ key: "b" }],
      stopped: { reason: expect.stringContaining("lost removal confirmation") },
    });
    expect(await identity("new")).toBeNull();
    expect(await identity("b")).toBeNull();
    const cleaned = await call<WorkflowOwnerStatus>(`${owner}/prune`, {
      generation: stopped.generation,
    });
    expect(cleaned).toMatchObject({
      completed: [{ key: "b", outcome: "alreadyAbsent" }],
      pending: [],
    });
    await expect(
      call(`${owner}/prune`, { generation: cleaned.generation }),
    ).resolves.toMatchObject({ completed: [] });
    await expect(
      call(`${owner}/destroy`, {
        generation: cleaned.generation,
        confirm: "DisposableParent",
      }),
    ).resolves.toMatchObject({ stopped: { reason: "resource is protected" } });
    expect(await identity("a")).not.toBeNull();
    expect(await identity("protected")).not.toBeNull();
    expect(await identity("child")).not.toBeNull();
    const handoff = {
      model: "DisposableFile",
      key: "a",
      reason: "Retain for manual cleanup",
    };
    await expect(
      call(`${owner}/forget`, {
        ...handoff,
        key: "protected",
        generation: cleaned.generation,
      }),
    ).resolves.toMatchObject({ handoffResult: { outcome: "blocked" } });
    const retained = await identity("a");
    await expect(
      call(`${owner}/forget`, { ...handoff, generation: cleaned.generation }),
    ).resolves.toMatchObject({
      active: [{ key: "protected" }],
      handoffResult: { outcome: "forgotten" },
    });
    expect(await identity("a")).toBe(retained);
    await expect(
      call(`${owner}/forget`, { ...handoff, generation: cleaned.generation }),
    ).rejects.toThrow(/stale workflow generation/);
    await expect(run("retained", { keys: ["a"] })).rejects.toThrow(
      /handed off/,
    );
    expect(await identity("a")).toBe(retained);
    await unlink(join(root, "a"));
    await run("absent", { keys: ["a", "protected"] });
    expect(await identity("a")).not.toBeNull();
    await run("leave-pending", { keys: ["protected"] });
    const source = await status();
    const destinationOwner = "App/DisposableDestination";
    const adopt = (id: string, input: Selection) =>
      apply(destinationOwner, id, input);
    await expect(
      adopt("wrong-target", { keys: ["a"], target: "wrong" }),
    ).rejects.toThrow(/recorded target/);
    expect(await status()).toEqual(source);
    const identities = [await identity("a"), await identity("child")];
    await expect(
      adopt("transfer", { keys: ["a", "child"], fail: true }),
    ).rejects.toThrow(/intentional fixture failure/);
    expect(await status()).toMatchObject({
      active: [{ key: "protected" }],
      pending: [],
    });
    await expect(
      call(`${owner}/prune`, { generation: source.generation }),
    ).rejects.toThrow(/stale workflow generation/);
    expect([await identity("a"), await identity("child")]).toEqual(identities);
    const interrupted = await call<WorkflowOwnerStatus>(
      `${destinationOwner}/status`,
    );
    await expect(
      call(`${destinationOwner}/prune`, { generation: interrupted.generation }),
    ).rejects.toThrow(/incomplete workflow run/);
    await adopt("resume", { keys: ["a", "child"] });
    const newOwner = await call<WorkflowOwnerStatus>(
      `${destinationOwner}/status`,
    );
    expect(newOwner.active.map(({ key }) => key)).toEqual(["a", "child"]);
    expect(
      (
        await call<WorkflowOwnerStatus>("App/DisposableChild/status")
      ).active.map(({ key }) => key),
    ).toEqual([]);
    const childStatus = await call<WorkflowOwnerStatus>(
      "App/DisposableChild/status",
    );
    await call("App/DisposableChild/destroy", {
      generation: childStatus.generation,
      confirm: "DisposableChild",
    });
    expect(await identity("child")).not.toBeNull();
    await call(`${destinationOwner}/destroy`, {
      generation: newOwner.generation,
      confirm: "DisposableDestination",
    });
    expect(await identity("child")).toBeNull();

    // Reciprocal adoption must not take either owner lock while waiting for the gate.
    const childOwner = "App/DisposableChild";
    await apply(childOwner, "before-swap", { keys: ["swap-child"] });
    await adopt("before-swap", { keys: ["swap-destination"] });
    const swapped = await Promise.all([
      apply(childOwner, "swap", { keys: ["swap-destination"] }),
      adopt("swap", { keys: ["swap-child"] }),
    ]);
    expect(
      swapped.map(({ ownership }) => ownership.active.map(({ key }) => key)),
    ).toEqual([["swap-destination"], ["swap-child"]]);

    await run("add-interruptible", { keys: ["protected", "interrupted"] });
    await run("drop-interruptible", { keys: ["protected"] });
    const ready = await status();
    expect(await cli("workflow", "status", "DisposableParent")).toEqual(ready);
    const dispatched = await call<{ invocationId: string }>(
      `${owner}/prune/send`,
      { generation: ready.generation },
    );
    await Promise.race([
      unlinkReached.promise,
      delay(4000).then(() => {
        throw new Error("did not reach the cleanup interruption point");
      }),
    ]);
    expect(await identity("interrupted")).toBeNull();
    expect(await status()).toMatchObject({
      retiring: "prune",
      pending: [{ key: "interrupted" }],
    });
    // Restate kills awaited child calls with their parent. Prune recovery
    // below verifies the interrupted child released the file object.
    await cli("kill", dispatched.invocationId);
    expect(
      await cli(
        "workflow",
        "prune",
        "DisposableParent",
        "--generation",
        String(ready.generation),
      ),
    ).toMatchObject({
      completed: [{ key: "interrupted", outcome: "alreadyAbsent" }],
      pending: [],
    });
    expect(
      await queryRows(
        fetch,
        adminUrl,
        `SELECT id FROM sys_journal WHERE id = ${sqlLiteral(dispatched.invocationId)} LIMIT 1`,
      ),
    ).toEqual([{ id: dispatched.invocationId }]);
    expect(await identity("interrupted")).toBeNull();

    const slow = run("slow", { keys: ["slow", "protected"] });
    try {
      await Promise.race([slowApplyStarted.promise, slow]);
      await expect(
        cli("state", "mv", fixture.name, "slow", "new-slow"),
      ).rejects.toThrow(/unfinished Restate invocation/);
      await apply(childOwner, "independent", {
        keys: ["swap-destination", "independent"],
      });
      expect(await identity("independent")).not.toBeNull();
      expect((await status()).incompleteRun).toBe("slow");
    } finally {
      releaseSlowApply.resolve();
    }
    await slow;

    // Defining an app without listing it must not register it or block cleanup.
    const retired = `App/${retiredDefinition.name}`;
    const inventory = await call("DisposableOrchestrator/first/seedRetired");
    const seeded = await request(admin, "services/App/state", {
      object_key: "DisposableRetired",
      new_state: {
        "workflow/inventory": Array.from(
          Buffer.from(JSON.stringify(inventory)),
        ),
      },
    });
    expect(seeded.status).toBe(202);
    await expect
      .poll(async () => {
        const response = await request(ingress, `${retired}/status`, {});
        return response.ok ? await response.json() : null;
      })
      .toMatchObject({
        generation: 12,
        active: [{ key: "retired-keep" }, { key: "retired-destroy" }],
        pending: [{ key: "retired-prune" }],
      });
    await expect(apply(retired, "new-attempt", { keys: [] })).rejects.toThrow(
      /unknown managed app/,
    );
    const oldKey = "retired-keep";
    const newKey = "/retired.path/owner's-file";
    const modelStatus = (key: string) =>
      call(`${fixture.name}/${encodeURIComponent(key)}/status`);
    const claimStatus = (key: string) =>
      call(`${fixture.name}/${encodeURIComponent(key)}/ownershipStatus`);
    const beforeMove = await call<WorkflowOwnerStatus>(`${retired}/status`);
    const oldState = await modelStatus(oldKey);
    const oldClaim = await claimStatus(oldKey);
    await expect(
      cli("state", "mv", fixture.name, "missing", newKey),
    ).rejects.toThrow(/source .* has no state/);
    await expect(
      cli("state", "mv", fixture.name, oldKey, "retired-destroy"),
    ).rejects.toThrow(/destination .* already has state/);
    expect(await modelStatus(oldKey)).toEqual(oldState);
    expect(await modelStatus(newKey)).toBeNull();
    expect(await call(`${retired}/status`)).toEqual(beforeMove);
    expect(
      await cli("state", "mv", fixture.name, oldKey, newKey, "--json"),
    ).toEqual({
      model: fixture.name,
      from: oldKey,
      to: newKey,
      owner: "DisposableRetired",
    });
    expect(await modelStatus(oldKey)).toBeNull();
    expect(await claimStatus(oldKey)).toBeNull();
    expect(await modelStatus(newKey)).toEqual(oldState);
    expect(await claimStatus(newKey)).toEqual(oldClaim);
    expect(await call(`${retired}/status`)).toEqual({
      ...beforeMove,
      generation: beforeMove.generation + 1,
      active: [{ ...beforeMove.active[0], key: newKey }, beforeMove.active[1]],
    });
    expect(await identity(oldKey)).not.toBeNull();
    expect(await identity(newKey)).toBeNull();
    await expect(
      call(`${retired}/prune`, { generation: beforeMove.generation }),
    ).rejects.toThrow(/stale workflow generation/);
    const pruned = await call<WorkflowOwnerStatus>(`${retired}/prune`, {
      generation: beforeMove.generation + 1,
    });
    const forgotten = await call<WorkflowOwnerStatus>(`${retired}/forget`, {
      generation: pruned.generation,
      model: fixture.name,
      key: newKey,
      reason: "Keep the artifact from the removed app",
    });
    await call(`${retired}/destroy`, {
      generation: forgotten.generation,
      confirm: "DisposableRetired",
    });
    expect(await identity("retired-prune")).toBeNull();
    expect(await identity("retired-keep")).not.toBeNull();
    expect(await identity("retired-destroy")).toBeNull();
  } finally {
    if (server?.pid && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill("SIGTERM");
      await exited;
    }
    endpoint.close();
    for (const listener of reservations) {
      if (listener.listening) {
        listener.close();
      }
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
