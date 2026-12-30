import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";

/** A remote operation could not proceed and reported a reason. */
export const RemoteBlockedResultSchema = z.strictObject({
  outcome: z.literal("blocked"),
  reason: z.string(),
});

/** A remote removal either completed, found nothing to remove or was blocked. */
export const RemoteRemovalResultSchema = z.union([
  RemoteBlockedResultSchema,
  z.strictObject({ outcome: z.enum(["removed", "alreadyAbsent"]) }),
]);

/** Parse a command result that treats a blocked operation as an error. */
export function parseUnblockedResult<T extends z.ZodType>(
  schema: T,
  stdout: string,
): z.output<T> {
  const result: unknown = JSON.parse(stdout);
  const blocked = RemoteBlockedResultSchema.safeParse(result);
  if (blocked.success) {
    throw new TerminalError(blocked.data.reason);
  }
  return schema.parse(result);
}
