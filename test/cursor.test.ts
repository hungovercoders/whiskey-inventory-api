import { expect, test } from "vitest";
import { decodeCursor, encodeCursor } from "../src/domain/cursor.ts";

test("a cursor round-trips the place a page ended", () => {
  expect(decodeCursor(encodeCursor("lagavulin 16"))).toBe("lagavulin 16");
  expect(decodeCursor(encodeCursor("éclair – 12 年"))).toBe("éclair – 12 年");
});

test("a cursor is opaque and safe to put in a URL", () => {
  expect(encodeCursor("lagavulin 16 ÿ?")).toMatch(/^[A-Za-z0-9_-]+$/);
});

test("the longest name key still fits the contract's cursor", () => {
  // 100 characters, each folding to three two-byte characters.
  expect(encodeCursor("\u0399\u0308\u0301".repeat(100).toLowerCase()).length).toBeLessThanOrEqual(1024);
  expect(decodeCursor(encodeCursor("\u03b9\u0308\u0301".repeat(100)))).toBe("\u03b9\u0308\u0301".repeat(100));
});

test.each([
  ["not base64", "made-up"],
  ["empty", ""],
  ["padded", `${encodeCursor("a")}==`],
  ["not text", Buffer.from([0xff, 0xfe]).toString("base64url")],
  ["longer than any name key", encodeCursor("x".repeat(601))],
])("a cursor that is %s is rejected", (_what, cursor) => {
  expect(decodeCursor(cursor)).toBeUndefined();
});
