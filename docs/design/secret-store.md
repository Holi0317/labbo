# Secret store

[src/secrets](../../src/secrets/)

Workflows passes logical reference for credentials around. Should never pass
credentials, especially across restate serialization boundary as those would get
stored in plain text in restate.

The only secret store implementation today is 1password (onepassword.ts). It is
configured to use `OP_SERVICE_ACCOUNT_TOKEN` and have read write access to
`homelab` vault. All items are stored under that vault.

onepassword secret store will convert `/` into `.` in the secret name.

## Naming convention

In model specs:

- Use `secretRef` or `...SecretRef` for an input that is referring to a secret
- Use `...SecretDestination` for a credential the model publishes to
- Secrets should be named as `<namespace>/<item>`. The actual naming scheme is
  pretty loose so adapt to how we name existing secrets

## Design principal

While we only have 1password as the only secret store (and probably will ever
only this), when designing `SecretStore` interface and related features, make sure:

- Never use functions in onepassword.ts directly. All interaction should go through `SecretStore` interface
- Consider `SecretStore` as an adapter, where we can implement it via other
  backends, like AWS SSM, GCP Secret Manager and Hashicorp Vault.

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
  password and optional `labbo-secret-metadata` JSON string map. It never edits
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

## Templates

Use `{{secret:name}}` to insert a secret into text. `name` is a local alias,
not a vault item name. Map it to a logical secret reference in
`secretReferences`. For example, the
[Storage Box credentials file](../../src/app/machine/storage-credentials.ts)
uses this shape in its `File` spec:

```ts
const spec = {
  owner: "0",
  group: "0",
  mode: "0600",
  content: "username={{secret:user}}\npassword={{secret:password}}\n",
  secretReferences: {
    user: "hetzner/storagebox/user",
    password: "hetzner/storagebox/password",
  },
};
```

Models should document which field would get templated.

### Syntax

The [renderer](../../src/template/render.ts) only recognizes `{{secret:name}}`.
Names are case-sensitive and contain one or more ASCII letters, digits, dots,
underscores or hyphens. There are no spaces in a placeholder; for example,
`{{ secret:user }}` and `{{secret:storagebox/user}}` are left as literal text.
Every recognized name must have a binding or rendering fails. Unused bindings
are not resolved. Each name is resolved once per render, even if it appears
more than once.

Values are inserted verbatim, including newlines. There is no quoting,
escaping, trimming or second pass over the inserted values. Use this only
where the value is already safe for the destination format; the renderer
does not escape YAML, shell text, or URL components.

## Proposed: generated inputs

For an ordinary workflow-generated password, generate only when the destination
is absent. Reuse the stored value on retries, including after a lost activity
result. Retain it by default. If a workflow must retire a vault item, model it
as a separate owned resource bound to the stable workflow owner, not a run ID
or issuer metadata.
