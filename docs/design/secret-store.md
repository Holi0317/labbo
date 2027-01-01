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
- Name secrets `<namespace>/<purpose>`. Include the lifecycle when it
  clarifies the purpose, for example `zitadel/bootstrap-admin-password`.
  Existing items can be renamed when useful; update their references together
  and preserve the value. Names never grant permissions.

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

A `SecretRef` grants no write or retirement authority. Publishing a credential
does not grant permission to revoke it. A workflow may own a host-side copy
without owning the vault item. Enforce lifecycle at the operation that uses
the secret, not in a naming prefix or a second inventory.

- **Workflow-rotated credentials.** Explicitly authorize the workflow to
  rotate and publish a named credential. A workflow can also be the
  designated generator on fresh bootstrap, as planned for the PostgreSQL
  superuser. Generation and rotation are separate operations. Other
  credentials, such as Jellyfin's OIDC client secret, are issued by a
  provider rather than generated locally.
- **Externally managed credentials.** The operator replaces the credential
  at the issuer, updates Labbo's input, and runs the consuming workflows.
  Labbo neither issues nor revokes it. The operator decides when to revoke
  the old credential; overlap is optional. For the 1Password service-account
  token, update and restart the worker before running workflows.
- **Bootstrap admin passwords.** Use only to initialize a fresh instance.
  The operator takes over the account, changes its password, and keeps the
  live value in a personal vault. After handoff, treat the bootstrap value as
  stale: do not use it to log in, verify, or reset the existing account. A
  fresh instance gets a fresh bootstrap password.
- **Keys tied to persisted data.** Keep them with the corresponding backups.
  Do not include them in generic rotation. Changing one requires a
  service-supported migration or recovery procedure; see the
  [Zitadel master key](zitadel.md#recovery-material).

The store currently has no operation to update or delete a vault item.
[Podman secret refresh](../../src/resource/podman/secret.model.ts) checks
existence, not content. Apply can replace a bound secret, but it does not
recreate the consumer. To adopt a replacement, recreate the consuming
container and verify it can use the credential. Do not replace the secret
out of band behind an existing ownership binding.

If a workflow must retire a vault item, model it as a separate owned resource
bound to the stable workflow owner, not a run ID or issuer metadata.

### Proposed: generate missing credentials on fresh bootstrap

A designated workflow may generate a credential when the vault destination is
absent **and** the service is confirmed fresh. The first case is AppPostgres:
generate `postgres/superuser` only if the cluster is uninitialized and no
host-side secret copy exists. A missing item on an existing installation is
a recovery problem, not permission to generate a different password.

Reuse a usable item without editing it. Fail on malformed or ambiguous items
and provider errors; none means absence. Generate and publish in the same
durable activity, so a retry after a lost result can reuse the stored value.
Generation does not grant overwrite or retirement rights.

### Proposed: rotation during app apply

- Trigger rotation explicitly through each app's typed `rotateSecrets` input.
  Select app-defined targets, not arbitrary vault references. Ordinary apply
  never rotates an existing credential.
- Call one lifecycle helper per selected credential in the normal apply order.
  Reconcile the full current app spec, including unrelated changes. The
  helper owns the issuer-specific cutover; apply owns the consumer rollout.
- Rotate once per apply run and target. Stage a locally generated replacement
  durably before changing the service. For a provider-issued secret, define
  recovery if issuance succeeds but publication fails. A retry must not
  blindly issue another credential, and a later apply must not restore the
  old value over an unfinished cutover.
- Verify fresh authentication rather than relying on a readiness check.
  For a PostgreSQL app login, recreate the consuming app as needed. For the
  PostgreSQL superuser, refresh the bootstrap projection without restarting
  the database solely for rotation.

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
