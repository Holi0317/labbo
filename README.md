# Homelab

TypeScript workflows run on a local Restate worker and manage one Debian host
through Tailscale SSH. The design borrows resource tracking from Terraform,
reconciliation from Kubernetes, agentless host management from Ansible and
command steps from GitHub Actions.

**Workflow runs change the server.** For a replacement
host, start with [provision a new server](docs/playbooks/new-server.md).
If the identity database was reset, see [rebuild Zitadel](docs/playbooks/zitadel-rebuild.md).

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
pnpm lab --help
```

Restate keeps its journal and object state in `.restate/`. The CLI uses
local ingress (`:8080`) and [admin/UI](http://127.0.0.1:9070) by default;
`LAB_INGRESS_URL` and `LAB_ADMIN_URL` override them.

## Run and inspect

For a full converge, use a **fresh workflow key and a fresh input `runId`**.
The key identifies `Machine`; `runId` prefixes the child workflow keys.
Generate one new value for both on every run:

```sh
run_id="machine-$(uuidgen)"
pnpm lab workflow Machine "$run_id" --input "{\"runId\":\"$run_id\"}"
```

Submission returns an invocation ID, not a success verdict. Use `--wait` to
wait for completion, or inspect the run and individual owners separately:

```sh
pnpm lab runs
pnpm lab status <invocation-id>
pnpm lab workflow status MachineBootstrap
pnpm lab model SystemdUnit srv-persistent.mount status
```

Model `status` reads the saved snapshot. `refresh` observes the remote resource
and updates that snapshot. Neither is an apply plan. For recovery, `kill`
terminates an invocation, `purge` removes its journal, and `state wipe` clears
an object's stored state. None undoes remote changes.

## Design guides

- [Model lifecycle and ownership](docs/design/model-design-principles.md)
- [Remote execution and worker changes](docs/design/remote-execution.md)
- [Ingress](docs/design/ingress.md) and [Zitadel](docs/design/zitadel.md)
- [Secret store proposal](docs/design/secret-store.md)
