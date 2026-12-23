// Keeping events as data and compacting them (src/lib/data.ts), on a bucket of the test's own.
import { parquetReadObjects } from "hyparquet";
import { expect, test } from "vitest";
import type { CloudEvent } from "../src/lib/cloudevents.ts";
import { compactStored, keep, type Layout, rawKeys, type Storage } from "../src/lib/data.ts";

const TYPE = "com.example.catalogue.beer.created.v1";
const layout: Layout = {
  majors: { v0: { raw: "events/v0/", parquet: "parquet/v0/" }, v1: { raw: "events/v1/", parquet: "parquet/v1/" } },
  objects: {
    v0: [{ name: "beer_created_v1", physicalName: TYPE, properties: [{ name: "id", logicalType: "string", required: true }, { name: "time", logicalType: "timestamp", required: true }] }],
    v1: [],
  },
};
const event = (id: string, time = "2026-03-02T10:00:00Z", type = TYPE) => ({ specversion: "1.0", id, source: "/beers", type, time, data: {} }) as CloudEvent;

function memory() {
  const objects = new Map<string, string | Uint8Array>();
  const storage: Storage = {
    list: async (prefix) => [...objects.keys()].filter((key) => key.startsWith(prefix)).sort(),
    text: async (key) => String(objects.get(key) ?? ""),
    put: async (key, body) => void objects.set(key, body),
  };
  return { storage, objects };
}

test("an event is kept under each major that describes its type, on the day it arrived, by its id", () => {
  expect(rawKeys(layout, event("e1"), new Date("2026-03-03T00:00:01Z"))).toEqual([`events/v0/type=${TYPE}/dt=2026-03-03/e1.json`]);
  // No contract describes it: it is kept nowhere.
  expect(rawKeys(layout, event("e2", undefined, "com.example.other.v1"))).toEqual([]);
  // An id is only ever part of a name.
  expect(rawKeys(layout, event("a/b"), new Date("2026-03-03T00:00:01Z"))[0]).toContain("/a%2Fb.json");
});

test("keeping an event twice keeps it once", async () => {
  const { storage, objects } = memory();
  await keep(storage, layout, event("e1"));
  await keep(storage, layout, event("e1"));
  expect(objects.size).toBe(1);
  expect(JSON.parse(String([...objects.values()][0]))).toMatchObject({ id: "e1", type: TYPE });
});

test("the last days are compacted to one Parquet file per type and day the events happened, each event once", async () => {
  const { storage, objects } = memory();
  const today = new Date("2026-03-03T12:00:00Z");
  // Arrived today; one happened yesterday, one today, one long ago.
  for (const given of [event("e1", "2026-03-02T23:59:00Z"), event("e2", "2026-03-03T08:00:00Z"), event("old", "2026-01-01T00:00:00Z")]) {
    objects.set(`events/v0/type=${TYPE}/dt=2026-03-03/${given.id}.json`, JSON.stringify(given) + "\n");
  }
  const done = await compactStored(storage, layout, { lookbackDays: 3, today });
  expect(done.days).toEqual(["2026-02-28", "2026-03-01", "2026-03-02", "2026-03-03"]);
  expect(done.written.map((file) => [file.day, file.events])).toEqual([
    ["2026-03-02", 1],
    ["2026-03-03", 1],
  ]);
  const parquet = objects.get(`parquet/v0/type=${TYPE}/dt=2026-03-02/events.parquet`) as Uint8Array;
  const rows = await parquetReadObjects({ file: parquet.buffer.slice(parquet.byteOffset, parquet.byteOffset + parquet.byteLength) as ArrayBuffer });
  expect(rows.map((row) => row.id)).toEqual(["e1"]);
  // Again changes nothing.
  const again = await compactStored(storage, layout, { lookbackDays: 3, today });
  expect(again.written).toEqual(done.written);
});

test("an event the contract's types cannot hold is said, and the rest are still compacted", async () => {
  const { storage, objects } = memory();
  const today = new Date("2026-03-03T12:00:00Z");
  objects.set(`events/v0/type=${TYPE}/dt=2026-03-03/bad.json`, JSON.stringify({ ...event("bad"), time: "not a time" }) + "\n");
  objects.set(`events/v0/type=${TYPE}/dt=2026-03-03/e1.json`, JSON.stringify(event("e1", "2026-03-03T08:00:00Z")) + "\n");
  const done = await compactStored(storage, layout, { today });
  expect(done.rejected).toEqual([{ major: "v0", type: TYPE, id: "bad", reason: "an event with no time" }]);
  expect(done.written.map((file) => file.events)).toEqual([1]);
});
