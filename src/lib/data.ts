// Events as data: every event the API publishes is also kept in R2, under the
// data contract (specs/contracts/datacontract.v<N>.yaml), for whoever analyses
// them after they were sent.
//   raw      <the major's prefix>type=<event type>/dt=<the day it arrived>/<event id>.json
//            the event as it was published, a line of JSON - the audit copy
//   parquet  <the major's parquet prefix>type=<event type>/dt=<the day it happened>/events.parquet
//            each day compacted, typed by the contract, each event once (compactor.ts)
// The forwarder keeps each event before it sends it (src/worker.ts), and the
// schedule compacts the last few days once a day. Both are written here against
// a Storage, so the same code runs in the Worker, on its bucket, and from the
// command line (local/data.ts).
import type { CloudEvent } from "./cloudevents.ts";
import { compact, type SchemaObject, window } from "./compactor.ts";

/** A bucket, as far as this needs one. */
export type Storage = {
  /** Every key under a prefix. */
  list(prefix: string): Promise<string[]>;
  text(key: string): Promise<string>;
  put(key: string, body: string | Uint8Array, contentType: string): Promise<void>;
};

/** Where each major's data is in the bucket, and what it describes: src/generated/data-locations.json and data.json. */
export type Layout = { majors: Record<string, { raw: string; parquet: string }>; objects: Record<string, SchemaObject[]> };

/** The Worker's bucket (the DATA binding) as Storage. */
export function bucketStorage(bucket: R2Bucket): Storage {
  return {
    async list(prefix) {
      const keys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, cursor });
        keys.push(...page.objects.map((object) => object.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return keys;
    },
    async text(key) {
      return (await (await bucket.get(key))?.text()) ?? "";
    },
    async put(key, body, contentType) {
      await bucket.put(key, body, { httpMetadata: { contentType } });
    },
  };
}

const day = (date: Date) => date.toISOString().slice(0, 10);

/** Where an event is kept: under each major whose contract describes its type, on the day it arrived. Named by its id, so keeping it twice keeps it once. */
export function rawKeys(layout: Layout, event: Pick<CloudEvent, "id" | "type">, arrived = new Date()): string[] {
  return Object.entries(layout.majors)
    .filter(([major]) => (layout.objects[major] ?? []).some((object) => object.physicalName === event.type))
    .map(([, where]) => `${where.raw}type=${event.type}/dt=${day(arrived)}/${encodeURIComponent(event.id)}.json`);
}

/** Keep a published event as data. An event no contract describes is kept nowhere: `task data:check` holds the contracts to what is published. */
export async function keep(storage: Storage, layout: Layout, event: CloudEvent): Promise<void> {
  for (const key of rawKeys(layout, event)) await storage.put(key, JSON.stringify(event) + "\n", "application/x-ndjson");
}

export type Compaction = { days: string[]; written: { major: string; type: string; day: string; events: number }[]; rejected: { major: string; type: string; id: string; reason: string }[] };

/**
 * Compact the raw JSON into Parquet: the last `lookbackDays` whole days, and
 * today so far. A day already compacted is written again from everything that
 * has arrived for it, so a late event is not lost and running it twice is safe.
 */
export async function compactStored(storage: Storage, layout: Layout, { lookbackDays = 3, today = new Date() } = {}): Promise<Compaction> {
  const days = window(today, lookbackDays, true);
  // An event lands on the day it arrived, which can be the day after it happened.
  const result: Compaction = { days, written: [], rejected: [] };
  for (const [major, where] of Object.entries(layout.majors)) {
    for (const object of layout.objects[major] ?? []) {
      const files = (await Promise.all(days.map((each) => storage.list(`${where.raw}type=${object.physicalName}/dt=${each}/`)))).flat();
      if (files.length === 0) continue;
      const lines = (await Promise.all(files.map((key) => storage.text(key)))).flatMap((content) => content.split("\n"));
      const compacted = compact(object, lines, new Set(days));
      result.rejected.push(...compacted.rejected.map((rejected) => ({ major, type: object.physicalName, ...rejected })));
      for (const file of compacted.files) {
        await storage.put(`${where.parquet}type=${object.physicalName}/dt=${file.day}/events.parquet`, file.parquet, "application/vnd.apache.parquet");
        result.written.push({ major, type: object.physicalName, day: file.day, events: file.events });
      }
    }
  }
  return result;
}
