import type { PodmanSecretResource } from "../../resource/podman/secret.ts";

export const dbSecret: PodmanSecretResource = {
  key: "nextcloud-db",
  spec: {
    secretRef: "postgres/nextcloud/password",
  },
};
