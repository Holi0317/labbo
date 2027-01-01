import type { PodmanSecretResource } from "../../resource/podman/secret.model.ts";

export const masterKeySecret: PodmanSecretResource = {
  key: "zitadel-master-key",
  spec: {
    preventDestroy: true,
    secretRef: "zitadel/master-key",
  },
};

export const adminPasswordSecret: PodmanSecretResource = {
  key: "zitadel-admin-password",
  spec: {
    preventDestroy: true,
    secretRef: "zitadel/admin-password",
  },
};
