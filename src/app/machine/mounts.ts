import type { SystemdUnitResource } from "../../resource/systemd/unit.ts";

export const persistentMount: SystemdUnitResource = {
  key: "srv-persistent.mount",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Persistent storage mount

[Mount]
What=/dev/disk/by-uuid/91aa51e7-96aa-45d8-ae2e-5ced3b4edc9d
Where=/srv/persistent
Type=ext4
Options=defaults,noatime

[Install]
WantedBy=local-fs.target
`,
  },
};

/**
 * Keep application state that needs POSIX metadata on /srv/persistent.
 * The Storage Box CIFS share lacks native symlinks and extended attributes.
 * Its hostname includes the account name, so keep it out of the journal.
 */
export const mediaMount: SystemdUnitResource = {
  key: "srv-media.mount",
  spec: {
    ssh: "athena",
    enabled: true,
    state: "running",
    preventDestroy: true,
    content: `[Unit]
Description=Hetzner Storage Box media mount (CIFS)
# WAN network route must exist before systemd attempts the mount
Wants=network-online.target
After=network-online.target

[Mount]
# The box hostname is the main-account username: //{{secret:storageboxUser}}.your-storagebox.de/backup
What=//{{secret:storageboxUser}}.your-storagebox.de/backup
Where=/srv/media
Type=cifs
# uid-agnostic 0777 presentation: the mount is shared by containers with
# distinct UIDs (Nextcloud www-data, Jellyfin, Immich); Hetzner SMB has no
# unix extensions, so real access is gated by the SMB session, not local
# mode bits.
Options=rw,seal,mfsymlinks,noserverino,cache=loose,actimeo=30,iocharset=utf8,credentials=/etc/cifs/storagebox.creds,file_mode=0777,dir_mode=0777

[Install]
WantedBy=local-fs.target
`,
    secretReferences: {
      storageboxUser: "hetzner/storagebox/user",
    },
  },
};
