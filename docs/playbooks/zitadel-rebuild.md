# Rebuild Zitadel on a fresh database

Use this after [server setup](new-server.md) with working PostgreSQL, Caddy,
public DNS and a registered worker. **For a database restore, keep the original
master key and matching bootstrap PAT.** Do not initialize a new identity
provider or replace credentials just because login is failing.

## 1. Start the issuer

Check the [bootstrap inputs](../design/zitadel.md#recovery-material) in
1Password. For a genuinely new instance, preserve old bootstrap material
separately so Login cannot pick up a stale `login-client.pat`. Use a new attempt
ID for a new apply; `--wait` waits for completion.

```sh
pnpm labbo workflow apply AppZitadel "zitadel-$(uuidgen)" --wait
```

Check `https://auth.holi0317.net/.well-known/openid-configuration` for the
expected issuer and open `https://auth.holi0317.net/ui/console`. First init
seeds **`zitadel-admin`**, not the email address or `hollis.wu`. Use the
`zitadel.admin-password` item in `homelab` and the account's actual login
name, including the initial organization domain if required.

## 2. Bootstrap the organization manually

1. In the Console, add `auth.holi0317.net` to the organization, complete any
   required validation and make it primary. A fresh organization may only
   have `zitadel.auth.holi0317.net`, causing “Organisation doesn't exist”.
2. Create the human account with username `hollis.wu` and verify access.
   The application workflows look up that exact username for grants.
3. Create a service user (`zitadel-admin-service`), add it as an organization
   member with `ORG_OWNER`, and generate a JSON key. Store the complete key
   JSON in the `password` field of `homelab` item `zitadel.admin-service-key`.
   Preserve the old key separately if rollback is possible. Avoid duplicate
   titles. The workflows cannot bootstrap the key they need to authenticate.

If the domain blocks Console access, use the login-client PAT from
`/srv/persistent/zitadel/bootstrap/login-client.pat` on the node (root only)
as bearer for `POST /v2/sessions` with `checks.user.loginName` and
`checks.password.password` for the bootstrap human. Use the returned session
token, not the PAT, as bearer for the organization requests:

```text
POST /management/v1/orgs/me/domains  {"domain":"auth.holi0317.net"}
POST /management/v1/orgs/me/domains/auth.holi0317.net/_set_primary
```

Return to the Console to finish setup. Keep passwords, tokens and key files
out of shell history, command arguments and logs.

## 3. Reconnect applications

If the worker retained inventory from the previous instance, review
`pnpm labbo workflow status AppGrafana` and `pnpm labbo workflow status AppJellyfin`.
Resolve stale ownership bindings before proceeding; do not destroy live
resources to clear an identity mismatch.

For a **new** Jellyfin registration, move the old `jellyfin.oidc-client-secret`
item aside so the destination is free. For an **existing** registration, use
[publication recovery](../design/zitadel.md#oidc-client-secret-publication)
instead. If the host still has the old `jellyfin-oidc-client-secret`, follow
[host secret replacement](../design/secret-store.md#rotation-and-ownership)
before running `AppJellyfin`.

```sh
pnpm labbo workflow apply AppGrafana "grafana-$(uuidgen)" --wait
pnpm labbo workflow apply AppJellyfin "jellyfin-$(uuidgen)" --wait
```

Grafana restarts during apply. Recreate the Jellyfin container if it still
has the previous client configuration. Restore any additional user grants
and test both sign-ins in a fresh browser session. Check that `hollis.wu`
has administrator access in both apps. Keep Grafana's local recovery form
at `/login?disableAutoLogin` available until SSO is verified.
