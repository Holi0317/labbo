import type { PodmanSecretResource } from "../../resource/podman/secret.ts";

/**
 * Caddy needs the Cloudflare token both during config validation and at
 * runtime for dynamic DNS.
 */
export const cloudflareSecret: PodmanSecretResource = {
  key: "cloudflare-api-token",
  spec: {
    ssh: "athena",
    preventDestroy: true,
    secretRef: "cloudflare/api-token",
  },
};
