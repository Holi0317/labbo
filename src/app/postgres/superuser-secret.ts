import type { PodmanSecretResource } from "../../resource/podman/secret.ts";

/**
 * POSTGRES_PASSWORD only takes effect at initdb. Rotate the password on
 * an initialized cluster through PostgresRole.
 */
export const superuserSecret: PodmanSecretResource = {
  key: "postgres-superuser",
  spec: {
    ssh: "athena",
    preventDestroy: true,
    secretRef: "postgres/superuser",
  },
};
