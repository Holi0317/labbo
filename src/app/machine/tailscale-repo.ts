import type { AptRepositoryResource } from "../../resource/apt/repository.ts";

export const tailscaleRepo: AptRepositoryResource = {
  key: "tailscale",
  spec: {
    ssh: "athena",
    name: "tailscale",
    uris: ["https://pkgs.tailscale.com/stable/debian"],
    suites: ["{{codename}}"],
    components: ["main"],
    signedBy: "/usr/share/keyrings/tailscale-archive-keyring.gpg",
    gpgKeyUrl:
      "https://pkgs.tailscale.com/stable/debian/{{codename}}.noarmor.gpg",
    comment: "Tailscale packages for debian {{codename}}",
  },
};
