# Model design principles

A model manages one kind of resource. A workflow decides which resources an
application needs and in what order. Put models in `src/resource/`, declarations
and workflows in `src/app/`, and register services in [the worker](../../src/worker.ts).

## Choosing a resource boundary

Split resources when they can change owners or be retired independently.
A PostgreSQL role can outlive a database. A restart, on the other hand, is an
operation on a unit, not a resource.

As in Terraform, a stable address ties a declaration to persistent state.
Unlike Terraform, this runtime doesn't generate a plan or infer a dependency
graph. Workflows express ordering directly: await prerequisites and run
independent work in parallel.

Use [`defineModel`](../../src/runtime/model.ts) for the lifecycle and
[`defineWorkflow`](../../src/runtime/workflow.ts) for orchestration. A workflow's
`scope.apply` declares a resource, even when nothing changes. Reads, `scope.call`
and internal model calls do not. For example, `SystemdUnit` uses `File` to
install its source. Don't also declare that file in the workflow: two model
addresses do not share a lock just because they write the same path.
`SystemdUnit` must still recognize its source file at removal time. Track
the artifacts a model owns, not every model it calls.

Keep domain policy out of the [SSH transport](remote-execution.md). Resolve
[secrets](secret-store.md) inside the activity that consumes them. A redacted
snapshot cannot remove plaintext already written to the Restate journal.

## Apply and observe

Like a Kubernetes controller, a model compares desired state with what it
observes. Reconciliation runs on demand, not continuously: `refresh` reports
drift, and a subsequent `apply` can correct it.

Put lasting intent in the Zod `spec` and one-off controls in method arguments.
For a native systemd unit, omitting `enabled` leaves enablement unmanaged;
`enabled: false` requests disablement.
`state: "running"` does not restart an active service. For example,
[bootstrap](../../src/app/machine/bootstrap.ts) explicitly restarts journald
because its drop-in can change independently of its unit file.

**Make normal apply safe to repeat, not all-or-nothing.** A remote write can
succeed before Restate records its result. After an ambiguous outcome, inspect
the target before repeating the write. Reuse a verified result, finish missing
steps, or stop and explain how to recover if identity is uncertain. Don't
regenerate a lost credential or replace an unfamiliar object to make a retry pass.

For example, [bootstrap](../../src/app/machine/terminfo.ts) runs `tic` every
time. If the upload succeeds but compilation fails, the next run sees an
unchanged source file. Skipping compilation then would leave stale terminfo.

A script isn't a transaction. Choose the guarantee the operation needs:

- Replace a [file](../../src/resource/file/service.ts) atomically so readers
  never see a partial write.
- Check network identity and consumers on the host immediately before removal.
  A separately journaled probe could replay an obsolete answer.
- Preserve the last working [Caddy configuration](ingress.md) so a failed
  deployment can restore service.

Prefer in-place updates. If replacement is necessary, detect it before removal
and require explicit consent. `allowRecreate` is not a universal model option.
Reject unsupported changes rather than silently dropping data.

`refresh` observes without mutating the target. The runtime calls it after
`apply` with the same resolved spec. Don't call back into the same exclusive
object through a client: it would wait on itself. A successful apply can still
report `converged: false`. Keep custom mutations exclusive; reserve shared
handlers for reads that don't write object state.

`status` reads `resource/current` without remote I/O. This snapshot records the
last requested spec, observation and apply outcome, not ownership. A failed
apply can leave an older observation; compare spec digests. Use `snapshotSpec`,
`snapshotApplyResult` and `snapshotError` to keep sensitive data out of durable
state. Observations must already be safe to store.

## Ownership and identity

Distinguish three identities:

- A **run** has a single-use workflow key.
- The **owner** is the workflow service name. Its inventory survives runs and
  changes of parent. Child workflows keep their own inventories.
- A **resource address** is the model name and key. One claim at that address
  records the owner, resolved target and version. The target guards against
  redirecting a key to another host or provider instance.

`WorkflowOwner` serializes runs and cleanup for one owner. `WorkflowDispatch`
serializes managed applies for each owner and resource address. Runs with
`adoptFrom` also pass through a shared gate **before** entering the destination
owner so two owners cannot each hold their own lock while waiting for the other.

A claim gives a workflow authority over a declaration, not necessarily the
artifact. Opt into [managed calls](../../src/runtime/ownership.ts) with
`ownership`. Resolve a stable, non-secret `target`. Use `bind` to distinguish:

- **External:** the workflow asserts a property of someone else's object.
  [Journald](../../src/app/machine/units.ts) belongs to the OS. Forgetting the
  assertion must not stop it or remove its file.
- **Owned:** retain only the evidence needed to recognize the exact artifacts
  in a validated `destroySpec`. Check that evidence before subsequent writes
  and again before removal. A provider ID or file identity can distinguish a
  replacement at the same name; matching contents cannot.
- **Unknown:** block cleanup. A pre-existing artifact, a reference or a prior
  observation is not proof of creation. Never discard a previous owned binding
  just because a later declaration omits a property.

### Systemd and Quadlet

[`SystemdUnit`](../../src/resource/systemd/unit.ts) handles both. The key is
the source filename without a directory, not the generated service name.
[Caddy](../../src/app/caddy/container.ts) uses `Network=ingress.network` but
depends on `ingress-network.service` in
`[Unit]`. Claiming the container doesn't grant rights to its network, mounted
data or credentials. Even owning a network source isn't enough to retire the
Podman network: the [host-side helper](../../src/resource/systemd/quadlet-network.py)
checks its creation identity, installed declarations and live consumers.

For Quadlets, `enabled` is ignored. Use `WantedBy=` in `[Install]` to start
them at boot; the [Podman generator applies the section][quadlet-install].
`state` still controls the service's current process state.

Before upgrading a worker that creates persistent Quadlet links, set
`enabled: false` on every Quadlet and converge once with the old worker.
Keep the same `WantedBy=` targets for that pass so it can find the old links.
If a Quadlet relied on the old implicit `default.target` link, add it
explicitly to `[Install]`. Verify the old links under `/etc/systemd/system`
are gone and the expected links under `/run/systemd/generator` exist before
switching workers. Then omit `enabled` from the Quadlet declarations.

Managed retirement still checks recorded link identities. Standalone
retirement refuses units with persistent enablement links it cannot prove it
owns.

[quadlet-install]: https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html#enabling-unit-files

### Moving a declaration

> **Not yet tried on Athena.** On the first cross-workflow transfer, append
> a short note here with the order of runs, what changed in both inventories
> and any recovery steps needed, even if the transfer did not finish.

Moving code into a helper doesn't change ownership. Renaming or splitting a
workflow does. Set `adoptFrom` on the destination to the previous service names
and move the declarations. A direct managed apply can transfer those claims
before mutation, even on a no-op. It cannot change the target or adopt an
arbitrary remote object. Check both inventories before removing `adoptFrom`.

Standalone mutations cannot bypass a claim. An audited `overrideApply` advances
the claim version and blocks cleanup until the owner reconciles it. It grants
neither ownership nor deletion rights.

## Retirement

> **Not yet tried on Athena.** On the first managed retirement, append a
> short note here with the operation attempted, what happened to the inventory
> and host artifacts, and any blockers or recovery steps. Record failed
> attempts too.

**Apply never prunes.** Only a complete, converged run promotes its declarations
to active inventory. Missing declarations become pending; redeclaring one
cancels its pending removal. Reconcile incomplete runs before cleanup.

Review `pnpm labbo workflow status <workflow>` first. Use its current generation
with the [workflow commands](../../src/cli/commands/workflow.ts):

- `prune` processes pending batches oldest first, reversing first-dispatch
  order within each batch. `destroy` then also processes active entries in
  reverse order and requires the exact workflow name as confirmation. Neither
  traverses child workflows.
- Automatic cleanup forgets verified external assertions and destroys owned
  artifacts only when supported. Unknown, unreconciled or protected claims
  block cleanup. A routine apply cannot lift recorded protection.
- To retain an artifact, stop declaring it and explicitly hand off its active
  or pending entry with `pnpm labbo workflow forget <workflow> <model> <key>
  --generation N --reason <text>`. This checks the recorded binding and
  protections without contacting the target. Like `terraform state rm`, it
  ends management immediately without deleting the artifact. Leaving the
  declaration in code requests management again on the next run.

### Implementing managed destroy

Remove only bound artifacts. Check live consumers, including stopped containers
and installed definitions that might need a secret on their next start. Never
cascade to dependencies or use a failed destroy as permission to forget.

Return `blocked` for a known obstacle, with a safe reason and recovery action.
Throw on failed inspection, uncertain mutation or failed verification. A failed
probe isn't evidence of absence. Verify the postcondition before reporting
`removed` or `alreadyAbsent`.

Cleanup stops at the first blocker or failure. Completed entries stay removed;
inspect status again and retry with the new generation. Versioned receipts let
the owner resume after an interrupted checkpoint without deleting a successor.
Never wipe model state to resolve an ownership conflict.

## Compatibility

- **Stored formats:** snapshots write `schemaVersion: 1`; the tag doesn't run
  a migration. For incompatible shapes or meanings, bump the format tag, decide
  how to read or upgrade existing entries and test old fixtures. Rebuild only
  disposable data explicitly. Never clear claims to make a new reader work.
- **SSH wire protocol:** both ends check v2. Bump for incompatible requests,
  replies or framing, not for a script edit. Runner installation tracks bytes
  by digest. See [remote execution](remote-execution.md).
- **Restate deployments:** changing durable operation order or call payloads
  can break replay. Drain old invocations or keep the old deployment immutable
  and available to them.
- **Claim versions and inventory generations:** these counters reject stale
  mutations of one resource or a reviewed inventory. Neither describes a
  storage format or software release.

## Before shipping a model

Test no-op and changed applies, a retry after partial success, and drift after
apply. For cleanup, cover a replaced identity, live consumer, failed probe,
already absent artifact and interrupted removal. Check that forgetting an
external assertion leaves the target untouched.
