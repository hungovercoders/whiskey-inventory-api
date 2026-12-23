// The Worker: every way into the API is a handler here. The router, the queue
// consumer and the forwarder are the skeleton's; what they hand work to is
// generated from the contracts.
import { routes } from "./generated/routes.ts";
import { type Check, sloCheck, watch } from "./lib/alerts.ts";
import { flush } from "./lib/metrics.ts";
import { createFetch } from "./lib/router.ts";
// component:consume:start
import { consumers } from "./generated/consumers.ts";
import { createConsumer, deadLetterCheck } from "./lib/consumer.ts";
// component:consume:end
// component:publish:start
import { createForwarder, forgetPublished, outboxCheck } from "./lib/forwarder.ts";
// component:publish:end
// component:data:start
import { env } from "cloudflare:workers";
import objects from "./generated/data.json" with { type: "json" };
import locations from "./generated/data-locations.json" with { type: "json" };
import { bucketStorage, compactStored, keep, type Layout } from "./lib/data.ts";
import { sinks } from "./lib/forwarder.ts";
import { createLogger } from "./lib/log.ts";
// component:data:end

const api = createFetch(routes);
/** What follows work that may have written, once it has been answered. */
const afterwards: (() => Promise<unknown>)[] = [];
/** What the schedule runs: each is told which cron fired (wrangler.jsonc, triggers). */
const scheduled: ((cron: string) => Promise<unknown>)[] = [];
const READS = ["GET", "HEAD", "OPTIONS"];
/** What is asked every five minutes whether something is wrong: the API's SLOs, and what a component adds (src/lib/alerts.ts). */
const checks: Check[] = [sloCheck];
scheduled.push((cron) => (cron === "*/5 * * * *" ? flush(Infinity).then(() => watch(checks)) : Promise.resolve()));

// component:consume:start
const consume = createConsumer(consumers);
checks.push(deadLetterCheck);
// component:consume:end
// component:publish:start
// Events an operation wrote to the outbox leave for the events queue as soon as
// its work is answered; every minute the schedule sends whatever that missed,
// and forgets published events that have been kept long enough.
const forward = createForwarder();
afterwards.push(forward);
checks.push(outboxCheck);
scheduled.push((cron) => (cron === "* * * * *" ? forward().then(() => forgetPublished()) : Promise.resolve()));
// component:publish:end
// component:data:start
// Every published event is kept in the bucket before it is sent, and once a
// day the last few days are compacted to Parquet (src/lib/data.ts). An API
// whose data contract names no server yet has no bucket, and keeps nothing.
const layout = { majors: (locations as { majors: Layout["majors"] }).majors, objects } as Layout;
const data = () => (env as unknown as { DATA?: R2Bucket }).DATA;
sinks.push(async (event) => {
  const bucket = data();
  if (bucket) await keep(bucketStorage(bucket), layout, event);
});
scheduled.push(async (cron) => {
  const bucket = data();
  if (cron !== "17 0 * * *" || !bucket) return;
  const log = createLogger({ job: "data-compaction" });
  const done = await compactStored(bucketStorage(bucket), layout, { lookbackDays: Number(process.env.DATA_LOOKBACK_DAYS ?? 3) });
  for (const rejected of done.rejected) log.error("event not compacted", rejected);
  log.info("compacted", { days: done.days, files: done.written.length, events: done.written.reduce((sum, file) => sum + file.events, 0), rejected: done.rejected.length });
});
// component:data:end

export default {
  async fetch(request, env, ctx) {
    const response = await api(request, env, ctx);
    ctx.waitUntil(flush().catch(() => {}));
    if (!READS.includes(request.method)) ctx.waitUntil(Promise.all(afterwards.map((run) => run())));
    return response;
  },
  // component:consume:start
  // Messages from the API's queue, and from its dead-letter queue.
  async queue(batch, _env, ctx) {
    await consume(batch);
    ctx.waitUntil(Promise.all(afterwards.map((run) => run())));
  },
  // component:consume:end
  async scheduled(controller) {
    await Promise.all(scheduled.map((run) => run(controller.cron)));
  },
} satisfies ExportedHandler<Env>;
