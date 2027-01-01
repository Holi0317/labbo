import type { ValkeyUserResource } from "../../resource/valkey/user.model.ts";

/**
 * Reserve database 0 for administration and 1–15 for consumers. These are
 * keyspaces, not access boundaries: SELECT isn't restricted by database.
 */
export const user: ValkeyUserResource = {
  key: "valkey.user",
  spec: {
    userName: "default",
    secretRef: "valkey/admin-password",
    adminSecretRef: "valkey/admin-password",
  },
};
