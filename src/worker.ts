// The Worker: every way into the API is a handler here. The router, the queue
// consumer and the forwarder are the skeleton's; what they hand work to is
// generated from the contracts.
import { routes } from "./generated/routes.ts";
import { type Check, sloCheck, watch } from "./lib/alerts.ts";
import { flush } from "./lib/metrics.ts";
import { createFetch } from "./lib/router.ts";
// component:consume:removed
// component:publish:removed
// component:data:removed

const api = createFetch(routes);
/** What follows work that may have written, once it has been answered. */
const afterwards: (() => Promise<unknown>)[] = [];
/** What the schedule runs: each is told which cron fired (wrangler.jsonc, triggers). */
const scheduled: ((cron: string) => Promise<unknown>)[] = [];
const READS = ["GET", "HEAD", "OPTIONS"];
/** What is asked every five minutes whether something is wrong: the API's SLOs, and what a component adds (src/lib/alerts.ts). */
const checks: Check[] = [sloCheck];
scheduled.push((cron) => (cron === "*/5 * * * *" ? flush(Infinity).then(() => watch(checks)) : Promise.resolve()));

// component:consume:removed
// component:publish:removed
// component:data:removed

export default {
  async fetch(request, env, ctx) {
    const response = await api(request, env, ctx);
    ctx.waitUntil(flush().catch(() => {}));
    if (!READS.includes(request.method)) ctx.waitUntil(Promise.all(afterwards.map((run) => run())));
    return response;
  },
  // component:consume:removed
  async scheduled(controller) {
    await Promise.all(scheduled.map((run) => run(controller.cron)));
  },
} satisfies ExportedHandler<Env>;
