# Design: Shared remote execution

The [`Ssh` model](../../src/resource/ssh/ssh.model.ts) owns SSH connections,
host key checks, runner installation and journaled execution. Domain models
use its methods rather than opening connections or shelling out to `ssh`,
`scp` or `rsync`. They own command ordering, idempotence, readiness checks
and [replacement decisions](./model-design-principles.md).

## Bind the target once

`sshTarget(ctx)` binds the single target configured in
[`config/ssh.yaml`](../../config/ssh.yaml). `LABBO_SSH_CONFIG` can point to
another file. All workers sharing a Restate instance must use the same
target. The config name is the stable `Ssh` object key, not a selector.
The target supplies the host, port, user, pinned host key and privilege.
Configuration requires `sudo: true` and uses the default privileged runner
path; individual commands cannot override either.

`Ssh` journals connection settings and the remote operation separately.
Replay uses the recorded settings. Call the target directly, **not** inside
another `ctx.run`. `exec`, `pipeExec` and `writeFile` can run concurrently;
await dependent operations in order.
`refresh` and `apply` probe the connection.

`connectTimeoutSec` (default 30 seconds) covers connection, key exchange
and authentication. Allow time for interactive Tailscale SSH authentication.
Increasing a command's `timeoutSec` won't extend that window.

## Writing commands

SSH commands borrow the GitHub Actions step model: `run` describes the work,
`env` supplies parameters and `shell` selects a script interpreter. Here
`run` also supports direct execution without a shell. Restate handles replay.

Prefer `argv` for one program. Pass dynamic arguments as separate words,
without shell quoting. Accept nonzero exits only when the domain operation
knows what they mean:

```ts
const target = sshTarget(ctx);
const probe = await target.exec({
  run: { argv: ["systemctl", "is-active", "--quiet", unit] },
  okExitCodes: [3],
});
```

For scripts, keep source constant and pass nonsecret parameters through
`env`. The runner stages a private file and substitutes its path for the
single `{0}` word in the interpreter argv. `shell` defaults to Bash with
`-e -o pipefail`; alternatives are `sh`, `python` or a custom argv template.
Read checked-in Python assets at module scope and ship them with the worker.

```ts
await target.exec({
  run: { script: 'test -d "$DIRECTORY"', shell: "sh" },
  env: { DIRECTORY: directory },
});
```

Both `exec` and `pipeExec` accept `env`, `cwd`, `umask`, `timeoutSec` and
`okExitCodes` alongside `run`. Zero always succeeds; `okExitCodes` adds
specific codes or `"any"` normal exit. Signals and timeouts still fail.
All three remote methods default to 300 seconds. `writeFile` writes UTF-8
content with mode `0600` by default; specify numeric `owner` and `group`
when ownership matters.

## Secrets and bulk input

Use `pipeExec` for stdin. Pass **references**, never resolved secrets, in
model requests. Keep values out of argv, environment, script source, paths,
logs, errors and resource state.

```ts
await target.pipeExec({
  run: { argv: ["podman", "secret", "create", name, "-"] },
  stdin: { secretRef, stripNewlines: true },
});
```

`stripNewlines` removes every CR and LF from a single secret; omit it to
preserve the value. To combine text and secrets in `pipeExec` stdin or
`writeFile` content, use [secret templates](secret-store.md#templates).

`Ssh` resolves references inside the activity that consumes them. For
secret-bearing `pipeExec`, it discards stderr and nonzero-exit stdout,
scrubs verbatim secret echoes from successful stdout and replaces transport
exceptions before journaling. Commands must still emit only safe metadata:
transformed secrets can evade literal redaction.

## Runner protocol

The transport checks the installed Python runner's SHA-256 against the
shipped asset, reinstalls on mismatch and caches verification per pooled
connection. Keep the runner and its parent directories under root control:
the transport launches `sudo -n python3 <runner path>`.

The [controller](../../src/resource/ssh/runner.ts) sends a length-prefixed
JSON request followed by child stdin bytes. The
[runner](../../src/resource/ssh/labbo_runner.py) executes argv directly
with an explicit base environment plus `env`, independent of SSH environment
forwarding. Child output streams back with a nonce-tagged JSON result trailer
on stderr. A protocol version mismatch fails the invocation.
The v2 trailer still uses `offswamp:` as its wire marker.

Test domain commands and state transitions without a network. `SshTransport`
supports fake transports for model tests; local SSH server tests exercise
the real runner. Smoke-test a new remote model through the configured target
before relying on it.

## Deploying incompatible request changes

The step with a `run` field is the Restate API, not the runner's wire format.
Journaled requests using an older shape cannot replay against the new worker.
Pause new submissions and use Restate's invocation list to drain outstanding
work, including upstream workflows and model calls that could still emit or
replay an old SSH request:

```sh
pnpm exec restate sql "SELECT id, target, status FROM sys_invocation WHERE status <> 'completed';"
```

In a watched checkout, stop the worker after draining and before switching
source. Start the new worker with its checked-in script assets and register
it before resuming submissions with updated callers. If you cannot drain the
affected invocations, postpone the cutover. Registering at a new URL alone
does not prevent an old workflow from issuing a fresh call to `Ssh`.

For the single-target cutover, flatten the old selected profile into the
top-level config without changing its name or host key pin. Apply the same
change to any `LABBO_SSH_CONFIG` override before restarting. Drop `ssh`
from caller specs and use `spec: {}` in direct `Ssh` calls. Existing
resource addresses and ownership claims stay in place; this is not a host
migration.
