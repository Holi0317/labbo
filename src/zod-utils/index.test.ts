import { describe, expect, it } from "vitest";
import * as z from "zod";
import * as zu from "./index.ts";

describe("sha256Hex", () => {
  it("accepts only unprefixed lowercase SHA-256 hex", () => {
    const schema = zu.sha256Hex();
    const digest = "ab01".repeat(16);

    expect(schema.safeParse(digest).success).toBe(true);
    for (const invalid of [
      digest.slice(1),
      `${digest}0`,
      digest.toUpperCase(),
      `sha256:${digest}`,
    ]) {
      expect(schema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("port", () => {
  it("accepts the full nonzero port range without coercion", () => {
    const schema = zu.port();

    for (const port of [1, 65535]) {
      expect(schema.safeParse(port).success).toBe(true);
    }
    for (const invalid of [0, 65536, 1.5, "443"]) {
      expect(schema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("utcDateTime", () => {
  it("preserves UTC timestamp text and rejects offsets and impossible dates", () => {
    const schema = zu.utcDateTime();

    expect(schema.parse("2024-02-29T23:59:59.123456Z")).toBe(
      "2024-02-29T23:59:59.123456Z",
    );
    expect(schema.safeParse("2024-02-29T23:59:59+00:00").success).toBe(false);
    expect(schema.safeParse("2023-02-29T23:59:59Z").success).toBe(false);
  });
});

describe("jsonString", () => {
  it("decodes and encodes JSON text inside an enclosing schema", () => {
    const schema = z.object({
      payload: zu.jsonString(z.strictObject({ count: z.int() })),
    });

    expect(schema.decode({ payload: '{ "count": 2 }' })).toEqual({
      payload: { count: 2 },
    });
    expect(schema.encode({ payload: { count: 2 } })).toEqual({
      payload: '{"count":2}',
    });
  });

  it("reports malformed JSON and valid JSON with invalid fields as validation errors", () => {
    const schema = zu.jsonString(z.strictObject({ count: z.int() }));
    const malformed = schema.safeDecode('{"count":');
    const wrongType = schema.safeDecode('{"count":"2"}');

    expect(malformed.error?.issues).toMatchObject([
      { code: "invalid_format", format: "json", path: [] },
    ]);
    expect(wrongType.error?.issues).toMatchObject([
      { code: "invalid_type", path: ["count"] },
    ]);
  });
});
