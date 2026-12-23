// Holding the API to its SLOs (src/lib/alerts.ts, src/lib/metrics.ts).
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { breaches, changes, type Counts, type Slo } from "../src/lib/alerts.ts";
import { bucketOf, SLOWER } from "../src/lib/metrics.ts";

const counts = (operation_id: string, bucket_ms: number, requests: number, server_errors = 0): Counts => ({ operation_id, bucket_ms, requests, server_errors });

test("a duration is counted in the first bucket that holds it, and anything slower in the last", () => {
  expect(bucketOf(0, [100, 500])).toBe(100);
  expect(bucketOf(100, [100, 500])).toBe(100);
  expect(bucketOf(101, [100, 500])).toBe(500);
  expect(bucketOf(9000, [100, 500])).toBe(SLOWER);
});

test("availability: more server errors than the objective allows is an alert, the template's own 1% without an SLO", () => {
  expect(breaches([], [counts("list_v0", 100, 100, 1)])).toEqual([]);
  expect(breaches([], [counts("list_v0", 100, 100, 2)])).toEqual([expect.objectContaining({ name: "api-availability" })]);
  expect(breaches([{ kind: "availability", target: 0.999 }], [counts("list_v0", 100, 1000, 2)])).toEqual([expect.objectContaining({ name: "api-availability", detail: expect.stringContaining("2 of 1000") })]);
  // Too few requests say too little.
  expect(breaches([], [counts("list_v0", 100, 5, 5)])).toEqual([]);
});

test("latency: more requests slower than the objective's value than its percentile allows, for the API or one operation", () => {
  const api: Slo = { kind: "latency", stat: "p95", milliseconds: 500 };
  expect(breaches([api], [counts("list_v0", 500, 96), counts("get_v0", 1000, 4)])).toEqual([]);
  expect(breaches([api], [counts("list_v0", 500, 90), counts("get_v0", SLOWER, 10)])).toEqual([expect.objectContaining({ name: "api-latency", detail: expect.stringContaining("10 of 100") })]);
  const one: Slo = { kind: "latency", stat: "p99", milliseconds: 250, operation: "get_v0" };
  expect(breaches([one], [counts("list_v0", 1000, 100), counts("get_v0", 250, 100)])).toEqual([]);
  expect(breaches([one], [counts("get_v0", 250, 90), counts("get_v0", 500, 10)])).toEqual([expect.objectContaining({ name: "operation-latency", detail: expect.stringContaining("get_v0") })]);
});

test("an alert is told once when it starts and once when it stops", () => {
  const firing = [{ name: "api-availability", detail: "x" }];
  expect(changes(firing, [])).toEqual({ started: firing, stopped: [] });
  expect(changes(firing, ["api-availability"])).toEqual({ started: [], stopped: [] });
  expect(changes([], ["api-availability"])).toEqual({ started: [], stopped: ["api-availability"] });
});

test("every alert the Worker can raise has a section of the runbook that says what to do", () => {
  const source = ["src/lib/alerts.ts", "src/lib/consumer.ts", "src/lib/forwarder.ts"].map((file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } }).join("\n");
  const names = [...new Set([...source.matchAll(/name: (?:[^"\n]*\? )?"([a-z-]+)"(?: : "([a-z-]+)")?/g)].flatMap((match) => [match[1]!, match[2]]).filter((name): name is string => Boolean(name)))];
  expect(names).toEqual(expect.arrayContaining(["api-availability", "api-latency", "operation-latency"]));
  const headings = [...readFileSync("docs/runbook.md", "utf8").matchAll(/^#+ (.+)$/gm)].map((match) => match[1]!.toLowerCase().replace(/[^a-z0-9 -]/g, "").trim().replace(/ /g, "-"));
  expect(names.filter((name) => !headings.includes(name))).toEqual([]);
});
