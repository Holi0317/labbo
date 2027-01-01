import type { PodmanSecretResource } from "../../resource/podman/secret.model.ts";

/**
 * Mount both passwords as files for Grafana's __FILE entrypoint support
 * rather than embedding them in the container environment.
 */
export const adminPasswordSecret: PodmanSecretResource = {
  key: "grafana-admin-password",
  spec: {
    preventDestroy: true,
    secretRef: "grafana/admin-password",
  },
};

export const dbPasswordSecret: PodmanSecretResource = {
  key: "grafana-db-password",
  spec: {
    preventDestroy: true,
    secretRef: "grafana/db-password",
  },
};
