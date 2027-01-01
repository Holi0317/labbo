# Provision a new server

This is a single-host deployment. Replacing `athena` redirects existing
workflows; it does not add a second server. Drain active runs and stop the
worker before changing the target. Keep console access throughout cutover.

## 1. Prepare the host and volume

Create the Hetzner server outside this repository using Debian trixie. Attach
the persistent volume. Before moving an existing volume, back it up, stop
writers on the old host and unmount it there.

From the provider console or a trusted root SSH session, use `lsblk -f` and
`blkid` to identify the attached volume. **Never format a volume being reused.**
Only for an intentionally empty volume, run `mkfs.ext4` on the verified device
and read its new filesystem UUID with `blkid`.

Set `persistentMount`'s `What=/dev/disk/by-uuid/<uuid>` in
[mounts.ts](../../src/app/machine/mounts.ts). Bootstrap starts this ext4 mount
at `/srv/persistent`. Do not configure a competing mount in `/etc/fstab`.
`/srv/media` is a separate CIFS mount; confirm the Hetzner Storage Box is
reachable from the new server and its credentials are in 1Password.

## 2. Enable remote execution

As root, install the prerequisites for the SSH runner and create the account
allowed by the tailnet SSH policy:

```sh
apt-get update
apt-get install -y ca-certificates curl python3 sudo
useradd -m -G sudo hollis.wu
printf '%s\n' 'hollis.wu ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/90-athena
chmod 0440 /etc/sudoers.d/90-athena
visudo -c
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up --ssh --advertise-exit-node --accept-routes
```

Authorize the node, apply its tags, disable key expiry and approve the exit
node in the Tailscale admin console. Confirm the assigned MagicDNS name and
tailnet IP belong to the new machine, not the retired one.

From the operator machine, inspect the **Tailscale SSH** ED25519 fingerprint:

```sh
host=sg-athena.tail351aa.ts.net  # substitute the assigned name
ssh-keyscan -t ed25519 "$host" | ssh-keygen -lf -
```

Verify the fingerprint independently before trusting it (for example, scan
the new node's tailnet IP from another trusted tailnet machine). The public
OpenSSH daemon may use a different key. Update `host` and `hostKeyFingerprint`
in [config/ssh.yaml](../../config/ssh.yaml). Keep `name` to preserve the
`Ssh/athena` object address. Existing ownership claims still refer to the
old host identity; changing the pin does not move the claims. Test access:

```sh
ssh "hollis.wu@$host" 'sudo -n python3 --version'
```

Install a recovery SSH key, test it and disable root password login. Update
Cloudflare A/AAAA records for changed public addresses. In particular,
`auth.holi0317.net` must resolve only to the new host; remove stale records
for both address families.

## 3. Converge and check the result

[Start the control plane](../../README.md#start-the-control-plane) with the
updated configuration. Use a fresh `Machine` key **and** fresh `--input`
`runId` on every attempt; reusing the latter reuses child workflow keys.

```sh
run_id="machine-$(uuidgen)"
pnpm labbo workflow Machine "$run_id" --input "{\"runId\":\"$run_id\"}"
pnpm labbo runs
pnpm labbo status <invocation-id>
```

`MachineBootstrap` installs packages, starts the persistent mount, configures
Podman and journald, and compiles Ghostty terminfo with `tic`. Storage and
base services follow, then dependent applications, with Grafana last. Inspect
failed children in the [Restate UI](http://127.0.0.1:9070) before retrying.
Correct any `tic` failure and rerun bootstrap with a new key.

```sh
ssh "hollis.wu@$host" 'findmnt --mountpoint /srv/persistent && findmnt --mountpoint /srv/media'
ssh "hollis.wu@$host" 'systemctl --failed; sudo -n podman ps'
```

If Zitadel started with an empty database, the previous admin key cannot
manage it. Follow [rebuild Zitadel](zitadel-rebuild.md) to restore API access,
set the primary organization domain and reconnect downstream applications.
Check an actual Grafana sign-in before retiring the old host.
