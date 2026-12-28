import * as z from "zod";

/** Numeric Unix user ID, written as a decimal string. */
export const UidSchema = z.string().regex(/^[0-9]+$/);

/** Numeric Unix group ID, written as a decimal string. */
export const GidSchema = UidSchema;

/** Octal permission bits, including an optional leading special-mode digit (both 0644 and 644 are accepted). */
export const FileModeSchema = z.string().regex(/^[0-7]{3,4}$/);

/** Octal process creation mask, from `0` through `0777`. */
export const UmaskSchema = z.string().regex(/^0?[0-7]{1,3}$/, {
  error: "Shell umask must be an octal value from 0 through 0777",
});

/**
 * Environment variable name that is also a valid shell identifier.
 *
 * This is just some sane environ key validation. Some valid environ might get
 * rejected by this regex.
 */
export const EnvironKeySchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, {
  error: "Invalid shell environment variable name",
});

/** Normal Unix process exit status, from 0 to 255. */
export const ProcExitCodeSchema = z.int().min(0).max(255);
