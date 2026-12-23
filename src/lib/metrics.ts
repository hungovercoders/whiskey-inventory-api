// What the router records of every request, for the SLOs in specs/slos to be
// measured from: when it was, which operation, whether it was answered with a
// server error, and how long it took - as a count in a duration bucket, so a
// percentile can be read back without keeping every request.
// Counts gather in the isolate and are written to the database a few seconds
// apart (METRICS_FLUSH_SECONDS, 10), once a request has been answered: a
// request never waits for its own measurement, and an isolate that is lost
// loses a few seconds of counts, never a request.
import slos from "../generated/slos.json" with { type: "json" };
import { db } from "./d1.ts";

/** Every latency an SLO names is a bucket's edge, so each SLO is measured exactly; the rest give the shape. */
export const BOUNDS: number[] = [...new Set([25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, ...(slos as { milliseconds?: number }[]).flatMap((slo) => (slo.milliseconds ? [slo.milliseconds] : []))])].sort((a, b) => a - b);
/** The bucket of anything slower than the last edge. */
export const SLOWER = 2_147_483_647;

export const bucketOf = (ms: number, bounds = BOUNDS) => bounds.find((bound) => ms <= bound) ?? SLOWER;

const pending = new Map<string, { requests: number; errors: number }>();
let flushed = Date.now();

/** Count one answered request. */
export function record(operationId: string, status: number, ms: number, at = new Date()): void {
  const key = `${at.toISOString().slice(0, 16)}|${operationId}|${bucketOf(ms)}`;
  const count = pending.get(key) ?? { requests: 0, errors: 0 };
  count.requests++;
  if (status >= 500) count.errors++;
  pending.set(key, count);
}

/** Write what has gathered, if it is time: added to what other isolates wrote for the same minute. */
export async function flush(now = Date.now()): Promise<void> {
  if (pending.size === 0 || now - flushed < Number(process.env.METRICS_FLUSH_SECONDS ?? 10) * 1000) return;
  flushed = now;
  const counts = [...pending];
  pending.clear();
  const add = db().prepare(
    `insert into request_metrics (minute, operation_id, bucket_ms, requests, server_errors) values (?, ?, ?, ?, ?)
     on conflict (minute, operation_id, bucket_ms) do update set requests = requests + excluded.requests, server_errors = server_errors + excluded.server_errors`,
  );
  try {
    await db().batch(counts.map(([key, count]) => add.bind(...(key.split("|") as [string, string, string]), count.requests, count.errors)));
  } catch (error) {
    // Not lost for one failed write: back to be written with the next.
    for (const [key, count] of counts) {
      const again = pending.get(key) ?? { requests: 0, errors: 0 };
      pending.set(key, { requests: again.requests + count.requests, errors: again.errors + count.errors });
    }
    throw error;
  }
}
