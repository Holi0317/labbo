# Labbo

This repository manages one Debian host, `athena`, over Tailscale SSH.
A local Restate worker runs the TypeScript workflows. **Workflow runs change
the server.**

For a replacement host, start with [provision a new server](docs/playbooks/new-server.md).
If the identity database was reset, see [rebuild Zitadel](docs/playbooks/zitadel-rebuild.md).

## Scope and assumptions

- **Run on demand, like an Ansible playbook.** You start a run; Restate
  journals the work and can resume it after interruption. Nothing continuously
  corrects drift. There is no separate plan phase or automatic pruning.
- **One deployment, several workflows.** [Machine](src/app/machine/workflow.ts)
  orders bootstrap, storage and application workflows. You can rerun an app
  separately when its prerequisites are ready. Each managed workflow keeps
  its own inventory across runs; `Machine` does not own it.
- **Build for this homelab.** Extend the runtime with models and workflows as
  this deployment needs them. Keep host and application choices in
  [the declarations](src/app/) rather than generalizing the runtime for
  hypothetical deployments. Adding an SSH profile alone does not make
  resource keys or workflow inventories independent per host.

## Start the control plane

From the repository root, run `mise install` and `pnpm install`. Check the
host and key pin in [config/ssh.yaml](config/ssh.yaml) before starting the
worker. Set `OP_SERVICE_ACCOUNT_TOKEN` under `[env]` in untracked
`mise.local.toml` for a 1Password service account scoped to the `homelab`
vault. The worker uses `op`, not your personal session. Restart it after
changing the token or SSH profiles.

```sh
pitchfork start restate worker
# Register the worker on a new Restate instance.
pnpm exec restate deployments register http://127.0.0.1:9080
pnpm labbo --help
```

Restate keeps its journal and object state in `.restate/`. The CLI uses
local ingress (`:8080`) and [admin/UI](http://127.0.0.1:9070) by default;
`LABBO_INGRESS_URL` and `LABBO_ADMIN_URL` override them.

[Pitchfork](pitchfork.toml) sets 30-day defaults for journal, idempotency
and workflow completion retention. Allow for that history on disk. Its
expiry does not retire resources or clear ownership.

When upgrading from the old names, pause submissions and drain outstanding work
before stopping the old `homelab` Pitchfork namespace. Keep `.restate/`, update
any `LAB_*` overrides to `LABBO_*`, then start the new `labbo` namespace. Do not
run the two workers concurrently: their APT operations use different lock paths.
The new worker installs and verifies `/usr/local/lib/labbo/runner.py` on first
use. Keep the old runner on the host until rollback is no longer needed.

## Run and inspect

For a full converge, use a **fresh workflow key and a fresh input `runId`**.
The key identifies `Machine`; `runId` prefixes the child app attempt IDs.
Generate one new value for both on every run:

```sh
run_id="machine-$(uuidgen)"
pnpm labbo workflow Machine "$run_id" --input "{\"runId\":\"$run_id\"}"
```

To converge one app instead, pass its stable owner key and a fresh attempt ID:

```sh
pnpm labbo workflow apply AppCaddy "caddy-$(uuidgen)" --input '{"restartContainer":false}' --wait
```

If submission is uncertain, resend the same attempt ID and input. Restate
deduplicates it within the configured idempotency retention window. Use a new
ID to run the app again, including after a completed failure.

Submission returns an invocation ID, not a success verdict. Use `--wait` to
wait for completion, or inspect the run and individual owners separately:

```sh
pnpm labbo runs
pnpm labbo status <invocation-id>
pnpm labbo workflow status MachineBootstrap
pnpm labbo model SystemdUnit srv-persistent.mount status
```

Model `status` reads the saved snapshot. `refresh` observes the remote resource
and updates that snapshot. Neither is an apply plan. For recovery, `kill`
terminates an invocation, `purge` removes its journal, and `state wipe` clears
an object's stored state. None undoes remote changes.

When upgrading from `WorkflowOwner`, stop submissions, let active invocations
finish, and register the worker. Copy each `WorkflowOwner` object's state to
the same key under `App` using the
[Restate admin API](https://docs.restate.dev/admin-api/service/modify-service-state).
Include owners with no app definition. Verify the copy before resuming
submissions. No app apply is needed. Invocation history and idempotency keys
stay at their old addresses; don't resubmit old attempts against `App`.

### Rename a resource key

Use `state mv` to rename a key within one model without touching the provider:

```sh
pnpm labbo state mv PostgresDatabase grafana.database grafana
```

Prepare the declaration change so the new key still refers to the **same
provider object**. This command does not validate the new key against the
model or change a database name, file path, or other provider identity.

Pause workflow submissions and all state writes, let outstanding Restate
invocations and admin mutations finish, and take a backup before moving.
The destination must have neither stored state nor App inventory references.
Reconcile any unfinished operation affecting the resource before trying again.

The command copies the resource's KV state and claim, updates its App
inventory and advances the inventory generation, then clears the old key
after verifying the copy. Invocation history and idempotency keys stay put.
The move is not atomic: if it fails, keep writes paused and inspect both keys
and the App inventory before completing the move or restoring the backup.
Resume only with the updated declarations in use.

### PostgreSQL and Valkey readiness

Systemd waits for a healthy container on startup. Each PostgreSQL and Valkey
workflow also runs a fresh Podman health check before provisioning roles,
databases or ACLs. These checks replace the old `postgres-ready.service` and
`valkey-ready.service` oneshots.

On an existing host, converge the new Quadlet files, then schedule a maintenance
restart of `postgres.service` and `valkey.service` to load the new health checks.
A workflow run does not replace a running container. Verify dependent services
after the restart. The old protected oneshots are no longer used; convergence
does not delete their files or release their claims.

## Design guides

- [Model lifecycle and ownership](docs/design/model-design-principles.md)
- [Remote execution and worker changes](docs/design/remote-execution.md)
- [Ingress](docs/design/ingress.md) and [Zitadel](docs/design/zitadel.md)
- [Secret store](docs/design/secret-store.md) and [templates](docs/design/secret-store.md#templates)
