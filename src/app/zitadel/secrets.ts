import type { PodmanSecretResource } from "../../resource/podman/secret.ts";

export const masterKeySecret: PodmanSecretResource = {
  key: "zitadel-master-key",
  spec: {
    ssh: "athena",
    preventDestroy: true,
    secretRef: "zitadel/master-key",
  },
};

export const adminPasswordSecret: PodmanSecretResource = {
  key: "zitadel-admin-password",
  spec: {
    ssh: "athena",
    preventDestroy: true,
    secretRef: "zitadel/admin-password",
  },
};
