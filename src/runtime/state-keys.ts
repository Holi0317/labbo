/** App virtual object that owns inventories, including removed app definitions. */
export const appServiceName = "App";
/** KV holding the App's active, pending, and interrupted declarations. */
export const inventoryKey = "workflow/inventory";
/** KV holding a resource's claim or the tombstone of a released claim. */
export const ownershipKey = "resource/ownership";
