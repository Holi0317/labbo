import * as z from "zod";

/** A lowercase hexadecimal SHA-256 digest without an algorithm prefix. */
export function sha256Hex() {
  return z.string().regex(/^[a-f0-9]{64}$/);
}

/** A TCP or UDP port number, excluding the reserved port zero. */
export function port() {
  return z.number().int().min(1).max(65535);
}

/** An ISO 8601 datetime string with a UTC `Z` suffix. */
export function utcDateTime() {
  return z.iso.datetime();
}

/** Decode JSON text with the supplied schema and encode it back to JSON text. */
export function jsonString<T extends z.ZodType>(schema: T) {
  return z.codec(z.string(), schema, {
    decode: (text, ctx) => {
      try {
        return JSON.parse(text) as z.input<T>;
      } catch {
        ctx.issues.push({
          code: "invalid_format",
          format: "json",
          input: text,
          message: "Invalid JSON string",
        });
        return z.NEVER;
      }
    },
    encode: (value) => JSON.stringify(value),
  });
}
