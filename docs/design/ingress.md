# Ingress on Athena

[AppCaddy](../../src/app/caddy/workflow.ts) owns the shared Podman network,
image, container and base configuration. Run it before site-owning apps.
Each app declares its own `CaddySite`; joining `ingress.network` makes a
frontend reachable by Caddy, not publicly routed. Explicit routes keep edge
policy out of container labels and keep the Podman socket out of Caddy.

## Public routes and DNS

Caddy publishes ports 80 and 443 and handles public TLS. Its admin API stays
inside the container. A public route and a DNS update are independent:
[Zitadel](../../src/app/zitadel/site.ts) routes `auth.holi0317.net` to its
login and API containers, while the [base configuration](../../src/app/caddy/config.ts)
separately lists that hostname for Cloudflare IPv4 and IPv6 updates. Adding
or retiring a site does not change the DDNS list.

The custom Caddy image runs `dynamic_dns` with the Cloudflare provider.
The [container](../../src/app/caddy/container.ts) injects the API token from
a Podman secret; generated JSON contains only an environment reference.
Scope the token to the required zone and DNS operations. This is address
maintenance, not an ACME DNS-01 challenge configuration.

## Tailnet routes

The tailnet is managed with OpenTofu in a separate private repository.
Before exposing a new app, create its Tailscale Service there and apply
the change. Choose a name safe to disclose in public Certificate Transparency
logs. Check that MagicDNS and HTTPS certificates are enabled, clients have
grants for TCP 80 and 443, and Athena is approved as a tagged service host.

Then set `tailnet.host` on the app's `CaddySite` and run its workflow. The
[Serve integration](../../src/resource/caddy/tailscale-serve.ts) advertises
the existing service. The first hostname label must match the service name:
`grafana.tail351aa.ts.net` maps to `svc:grafana`.

Tailscale Serve terminates HTTPS on 443 and forwards HTTP to `127.0.0.1:18080`.
Caddy selects the upstream by hostname. Serve forwards port 80 to
`127.0.0.1:18081` for a 308 redirect to the full HTTPS URL, preserving path
and query. Keep both host bindings on loopback, separate from public routes.
`http://grafana` can redirect; `https://grafana` fails before Caddy sees
the request because the certificate covers the full name only.

Use explicit Serve protocol flags. On Athena, importing `tcp:443` with an
HTTP backend via `set-config` produced plaintext HTTP on 443 instead of TLS
termination ([Tailscale #18381](https://github.com/tailscale/tailscale/issues/18381)).

## Shared changes and recovery

One [reconciler](../../src/resource/caddy/reconciliation.ts) combines all sites
into `caddy.json` and `tailscale-serve.service`. Retiring one site preserves
the shared artifacts. The reconciler refuses conflicting Serve state; withdraw
the old host before reusing a service identity for a different hostname.

For a running deployment, it validates changed JSON with the Caddy image,
withdraws removed services, replaces the file atomically and reloads Caddy
before advertising new services. Mounting the config directory rather than
the file lets the container see the replacement. A reload does not switch
images; run `AppCaddy` with `restartContainer: true` for that.

On failure the reconciler attempts to restore both the previous configuration
and local Serve state. If rollback remains unresolved, inspect the active
and backup files and local Serve settings, then rerun `AppCaddy` before
applying sites. A working listener alone does not prove the file is safe
for the next restart.

## Adopting a legacy installation

Only for an existing installation without shared ingress state, run
`AppCaddy` once with `{"restartContainer":false,"migrateExistingSites":true}`.
The rendered file digest and managed Serve endpoints and advertisements
must match the migration inventory. Do not stop or restart the legacy Serve
unit during adoption: its `ExecStop` clears every site.

Run the site-owning apps with unchanged declarations to claim their sites
before editing them. Run `AppHttpbin` separately; `Machine` does not include
it. Omit the migration flag on fresh installations and all subsequent runs.
