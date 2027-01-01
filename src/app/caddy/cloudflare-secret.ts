import type { PodmanSecretResource } from "../../resource/podman/secret.model.ts";

/**
 * Caddy needs the Cloudflare token both during config validation and at
 * runtime for dynamic DNS.
 */
export const cloudflareSecret: PodmanSecretResource = {
  key: "cloudflare-api-token",
  spec: {
    preventDestroy: true,
    secretRef: "cloudflare/api-token",
  },
};
