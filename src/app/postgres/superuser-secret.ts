import type { PodmanSecretResource } from "../../resource/podman/secret.model.ts";

/**
 * POSTGRES_PASSWORD only takes effect at initdb. Rotate the password on
 * an initialized cluster through PostgresRole.
 */
export const superuserSecret: PodmanSecretResource = {
  key: "postgres-superuser",
  spec: {
    preventDestroy: true,
    secretRef: "postgres/superuser",
  },
};
