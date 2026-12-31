import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import * as z from "zod";
import { RESOURCE_STATE_KEY } from "../runtime/model.ts";
import {
  appServiceName,
  inventoryKey,
  ownershipKey,
} from "../runtime/state-keys.ts";
import { appendPath, queryRows, requestJson, sqlLiteral } from "./restate.ts";

/** Restate state row with bytes encoded independently of the service's serde. */
const StateRowSchema = z.object({
  key: z.string(),
  bytes: z.string().regex(/^(?:[\da-f]{2})*$/),
});
/** An App state row with its owning object key. */
const AppRowSchema = StateRowSchema.extend({ service_key: z.string() });
/** Model instance address in the inventory, retaining entry metadata. */
const AddressSchema = z.looseObject({ model: z.string(), key: z.string() });
/** Claim identity cached in a declaration. */
const ClaimIdentitySchema = z.looseObject({
  owner: z.string(),
  target: z.string(),
  version: z.int().positive(),
});
/** A tracked resource and the owner inventory's copy of its claim. */
const DeclarationSchema = AddressSchema.extend({ claim: ClaimIdentitySchema });
/** Fields inspected or rewritten in App KV; retain all other fields. */
const InventorySchema = z.looseObject({
  generation: z.int().nonnegative(),
  active: z.array(DeclarationSchema),
  pending: z.array(DeclarationSchema),
  attempted: z.array(AddressSchema),
  incompleteRun: z.string().nullable(),
  retiring: z.enum(["prune", "destroy"]).optional(),
  handoff: AddressSchema.optional(),
  outgoing: AddressSchema.optional(),
});
/** Live claim identity and apply phase stored in model KV. */
const OwnershipSchema = z.object({
  target: z.string(),
  version: z.int().positive(),
  claim: z
    .object({
      owner: z.string(),
      phase: z.enum(["provisional", "reconciled", "overridden"]),
    })
    .nullable(),
});

type State = Map<string, string>;
const stateColumns = "key, encode(value, 'hex') AS bytes";

export async function moveState(
  fetcher: typeof fetch,
  adminUrl: string,
  model: string,
  from: string,
  to: string,
) {
  if (from === to) {
    throw new Error("source and destination keys must differ");
  }
  const source = `${model}/${from}`;
  const destination = `${model}/${to}`;
  const query = (sql: string) => queryRows(fetcher, adminUrl, sql);
  const readState = async (service: string, key: string): Promise<State> =>
    new Map(
      (
        await query(
          `SELECT ${stateColumns} FROM state WHERE scope IS NULL AND service_name = ${sqlLiteral(service)} AND service_key = ${sqlLiteral(key)}`,
        )
      ).map((raw) => {
        const row = StateRowSchema.parse(raw);
        return [row.key, row.bytes];
      }),
    );

  // Workflows can still dispatch new resource calls, even if neither address is busy yet.
  if (
    (
      await query(
        "SELECT id FROM sys_invocation WHERE status <> 'completed' LIMIT 1",
      )
    ).length > 0
  ) {
    throw new Error(
      "unfinished Restate invocation; pause submissions and drain invocations before moving state",
    );
  }
  if (
    (
      await query(
        "SELECT entry_id FROM sys_vqueue_entry_status WHERE entry_kind = 'state-mutation' AND stage <> 'finished' LIMIT 1",
      )
    ).length > 0
  ) {
    throw new Error(
      "unfinished Restate state mutation; wait for it to finish before moving state",
    );
  }
  const [original, destState, inventories] = await Promise.all([
    readState(model, from),
    readState(model, to),
    query(
      `SELECT service_key, ${stateColumns} FROM state WHERE scope IS NULL AND service_name = ${sqlLiteral(appServiceName)} AND key = ${sqlLiteral(inventoryKey)}`,
    ),
  ]);
  if (original.size === 0) {
    throw new Error(`source ${source} has no state`);
  }
  if (!original.has(RESOURCE_STATE_KEY) && !original.has(ownershipKey)) {
    throw new Error(
      `source ${source} has no model snapshot or ownership record`,
    );
  }
  if (destState.size > 0) {
    throw new Error(`destination ${destination} already has state`);
  }
  const ownershipBytes = original.get(ownershipKey);
  const ownership =
    ownershipBytes === undefined
      ? undefined
      : parseStateJson(OwnershipSchema, ownershipBytes, `${source} ownership`);
  // Valkey can have an outstanding ACL SAVE even after an invocation terminates.
  if (
    ownership?.claim?.phase === "provisional" ||
    original.has("valkey/acl-save-pending")
  ) {
    throw new Error(
      `unfinished resource operation at ${source}; reconcile it before moving state`,
    );
  }

  const matches = (entry: z.infer<typeof AddressSchema>, key: string) =>
    entry.model === model && entry.key === key;
  let inventoryUpdate: { owner: string; bytes: string } | undefined;
  for (const raw of inventories) {
    const row = AppRowSchema.parse(raw);
    const owner = row.service_key;
    const label = `${appServiceName}/${owner} inventory`;
    const inventory = parseStateJson(InventorySchema, row.bytes, label);
    const declarations = [...inventory.active, ...inventory.pending];
    const references = [
      ...declarations,
      ...inventory.attempted,
      inventory.handoff,
      inventory.outgoing,
    ];
    if (references.some((entry) => entry && matches(entry, to))) {
      throw new Error(
        `destination ${destination} is already referenced in ${label}`,
      );
    }
    if (!references.some((entry) => entry && matches(entry, from))) {
      continue;
    }
    if (
      inventory.incompleteRun !== null ||
      inventory.retiring ||
      inventory.handoff ||
      inventory.outgoing ||
      inventory.attempted.some((entry) => matches(entry, from))
    ) {
      throw new Error(
        `unfinished workflow operation in ${label}; reconcile it before moving state`,
      );
    }
    const entries = declarations.filter((entry) => matches(entry, from));
    const [entry] = entries;
    if (
      inventoryUpdate ||
      entries.length !== 1 ||
      ownership?.claim?.owner !== owner ||
      entry.claim.owner !== owner ||
      entry.claim.version !== ownership.version ||
      entry.claim.target !== ownership.target
    ) {
      throw new Error(
        `${label} does not match the ownership claim at ${source}; reconcile it before moving state`,
      );
    }
    entry.key = to;
    inventory.generation++;
    inventoryUpdate = {
      owner,
      bytes: Buffer.from(JSON.stringify(inventory)).toString("hex"),
    };
  }
  if (ownership?.claim && !inventoryUpdate) {
    throw new Error(
      `claim at ${source} has no matching App inventory; reconcile it before moving state`,
    );
  }

  let appUpdate: { owner: string; state: State } | undefined;
  if (inventoryUpdate) {
    const { owner, bytes } = inventoryUpdate;
    const state = await readState(appServiceName, owner);
    state.set(inventoryKey, bytes);
    appUpdate = { owner, state };
  }

  const replaceAndConfirm = async (
    service: string,
    key: string,
    state: State,
  ) => {
    const address = `${service}/${key}`;
    await requestJson(
      fetcher,
      appendPath(adminUrl, `/services/${encodeURIComponent(service)}/state`),
      {
        method: "POST",
        body: {
          object_key: key,
          new_state: Object.fromEntries(
            [...state].map(([name, bytes]) => [
              name,
              [...Buffer.from(bytes, "hex")],
            ]),
          ),
        },
        operation: `updating state of ${address}`,
      },
    );
    // HTTP 202 only means the state replacement was queued.
    const deadline = performance.now() + 5000;
    for (;;) {
      if (isDeepStrictEqual(await readState(service, key), state)) {
        return;
      }
      if (performance.now() >= deadline) {
        throw new Error(`timed out confirming state of ${address}`);
      }
      await delay(100);
    }
  };

  try {
    await replaceAndConfirm(model, to, original);
    if (appUpdate) {
      await replaceAndConfirm(appServiceName, appUpdate.owner, appUpdate.state);
    }
    await replaceAndConfirm(model, from, new Map());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `move ${source} to ${destination} could not be confirmed: ${detail}. Keep writes paused and inspect both keys and the App inventory before resuming.`,
      { cause: error },
    );
  }
  return { model, from, to, owner: inventoryUpdate?.owner ?? null };
}

function parseStateJson<Schema extends z.ZodType>(
  schema: Schema,
  bytes: string,
  label: string,
): z.output<Schema> {
  try {
    return schema.parse(JSON.parse(Buffer.from(bytes, "hex").toString("utf8")));
  } catch {
    throw new Error(`cannot read stored ${label}`);
  }
}
