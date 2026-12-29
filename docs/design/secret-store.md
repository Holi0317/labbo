# Secret store

Workflows pass logical references, not credentials. The worker's
[1Password adapter](../../src/secrets/onepassword.ts) maps each `/` to `.`
and reads the `password` field in `homelab`. For example,
`zitadel/admin-service-key` resolves to `op://homelab/zitadel.admin-service-key/password`.
The worker needs `op` and `OP_SERVICE_ACCOUNT_TOKEN` at startup; it does not
use an operator's interactive session.

## Current behavior

The [store](../../src/secrets/store.ts) runs inside activities. Resolve and
consume plaintext in the same activity, for example with
[`withSecret`](../../src/secrets/restate.ts). Return only non-secret results
and sanitized errors. Keep plaintext out of Restate inputs, state, journals
and logs. This boundary does not protect rendered files on the target host.

- `resolve` reads a value; `verify` performs the read without returning it.
- `exists` checks the exact item title. `inspect` returns `null` for absence,
  otherwise metadata and whether there is exactly one nonempty password.
  Duplicate titles and provider failures are errors, not missing items.
- `create` checks for an existing title, then creates a Login item with the
  password and optional `lab-secret-metadata` JSON string map. It never edits
  an item. The check and create are separate calls, not an atomic reservation.
  Avoid concurrent writers to the same destination.

Most inputs, including PostgreSQL passwords, are supplied externally.
[Zitadel OIDC publication](zitadel.md#oidc-client-secret-publication) is a
provider-issued output: the model writes the credential and checks its origin.
Issuer creation and storage are separate effects. On retry, the model can
recognize a completed publication, but stops if the existing app's credential
is missing or mismatched. It does not rotate to repair a failed write.

## Rotation and ownership

Writing a value or verifying its origin does not grant permission to retire
it. The store has no rotation or deletion operation. A workflow may own a
host-side copy independently of the vault item.

[Podman secrets](../../src/resource/podman/secret.ts) are checked for existence,
not compared with 1Password. Changing the vault alone and rerunning apply
will not refresh an existing copy. For a planned replacement, identify and
stop affected consumers, remove the old host secret once unused, then let
the owning workflow create the missing copy and recreate consumers. Do not
substitute a new host secret ID behind an existing ownership binding.

## Proposed: generated inputs

For an ordinary workflow-generated password, generate only when the destination
is absent. Reuse the stored value on retries, including after a lost activity
result. Retain it by default. If a workflow must retire a vault item, model it
as a separate owned resource bound to the stable workflow owner, not a run ID
or issuer metadata.
