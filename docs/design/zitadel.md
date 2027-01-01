# Zitadel authentication

[AppZitadel](../../src/app/zitadel/workflow.ts) owns the issuer
`https://auth.holi0317.net`. It requires ready Caddy ingress and the shared
PostgreSQL service. It prepares the `zitadel` role and database, bootstrap
storage, private network and Podman secrets, starts the API then Login V2,
and publishes the Caddy site. Neither container publishes a host port.

Caddy terminates TLS on the public edge. On `ingress.network` it sends
`/ui/v2/login` and its subpaths to `zitadel-login:3000` and everything else
to `zitadel-api:8080` over h2c for HTTP/2 and gRPC. Login calls the API
directly with the external host and scheme. Only the API needs the database.

## Recovery material

Keep the database, original 32-character master key and matching login-client
PAT together when planning a restore. The API writes `login-client.pat` on
first initialization under `/srv/persistent/zitadel/bootstrap` (root, `0700`);
the service sets the file to `0600`. Login mounts that directory read-only.

The API takes `zitadel/master-key` and `zitadel/admin-password` as environment
variables from Podman secrets. The latter seeds `zitadel-admin` once; editing
the vault item does not reset an existing account. The database password
`postgres/zitadel/password` is rendered into the API Quadlet's PostgreSQL DSN.
The DSN avoids a maintenance connection as the default `postgres` user during
`start-from-init`. Protect the rendered unit as credential-bearing material.

For a new database, follow the [fresh-instance playbook](../playbooks/zitadel-rebuild.md)
before running dependent workflows.

## Application integration

Each consuming workflow uses `zitadel/admin-service-key` to manage its own
project, roles, OIDC client and `hollis.wu` grant through the public API.
Both projects require a project role and assert roles in tokens. Assign other
users in the Console. The workflows feed the observed client ID into the
application configuration rather than pinning an ID across rebuilds.

- [AppGrafana](../../src/app/grafana/workflow.ts) registers a public PKCE
  client with no secret. It grants `admin` to `hollis.wu`, renders
  `/etc/grafana/grafana.ini` and restarts Grafana. OAuth provisions users on
  first login. `admin` grants server and organization administration; other
  admitted users get Viewer. Grafana uses one organization and no back-channel
  logout endpoint. Database-backed SSO settings override the file. Keep them
  clear and retain the local `admin` login at `/login?disableAutoLogin`.
- [AppJellyfin](../../src/app/jellyfin/workflow.ts) registers a confidential
  Basic client. Its SSO plugin requires `access` even for administrators;
  `hollis.wu` gets both `access` and `admin`. The plugin reads its configuration
  at startup. The workflow does not force a restart.

## OIDC client secret publication

Jellyfin sets `clientSecretDestination` to `jellyfin/oidc-client-secret`.
Before creating an app, the [OIDC model](../../src/resource/zitadel/oidc-app.model.ts)
checks that the destination is free. It publishes the one-time secret and
provenance together, then checks the record. For an existing app it requires
a nonempty password and matching `issuer` and `appId` in `labbo-secret-metadata`.
Use the Zitadel **app ID**, not the OAuth client ID. Matching metadata does
not prove the password still works.

If publication fails, inspect `jellyfin.oidc-client-secret` in `homelab`
before retrying. For a verified credential missing only metadata, add the JSON
field `{"issuer":"https://auth.holi0317.net","appId":"<current-app-id>"}`
without changing the password. Never relabel a previous app's credential.
Restore a known-good value for the current app or deliberately rotate in
Zitadel and update 1Password. Keep the previous item under a separate name
until sign-in succeeds. See the [secret store](secret-store.md) for host
secret replacement and the [playbook](../playbooks/zitadel-rebuild.md) for
consumer recovery.

## References

- [Zitadel deployment](https://zitadel.com/docs/self-hosting/deploy/compose)
- [Custom domains](https://zitadel.com/docs/self-hosting/manage/custom-domain)
