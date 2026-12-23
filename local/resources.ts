// What a stack is made of: the Worker and everything it is bound to, by kind,
// from the Wrangler config that makes it - the local stack's (ENV=local, the
// default), or a deployed one's (ENV=cloudflare NAME=<stack name>). The config
// is the whole description of a stack, so this is exactly what it has.
//   node local/resources.ts
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { GENERATED, write, type WranglerConfig } from "../scripts/wrangler-config.ts";

type Named = Record<string, unknown>;
const list = (value: unknown): Named[] => (Array.isArray(value) ? (value as Named[]) : []);

/** The resources a config names, a kind at a time. */
export function resourcesOf(config: WranglerConfig): Record<string, string[]> {
  const queues = config.queues as { producers?: Named[]; consumers?: Named[] } | undefined;
  const found: Record<string, string[]> = {
    worker: [config.name],
    d1: list(config.d1_databases).map((database) => `${database.database_name} (binding ${database.binding})`),
    queues: [...new Set([...list(queues?.producers), ...list(queues?.consumers)].flatMap((queue) => [queue.queue, queue.dead_letter_queue]).filter((name): name is string => typeof name === "string"))],
    r2: list(config.r2_buckets).map((bucket) => `${bucket.bucket_name} (binding ${bucket.binding})`),
    "rate limits": list(config.ratelimits).map((limit) => `${limit.name}: ${(limit.simple as Named).limit} requests in ${(limit.simple as Named).period}s`),
    schedules: list((config.triggers as { crons?: string[] } | undefined)?.crons?.map((cron) => ({ cron }))).map(({ cron }) => String(cron)),
  };
  return Object.fromEntries(Object.entries(found).filter(([, names]) => names.length > 0));
}

/** The resources, a heading per kind, each sorted by name. */
export function render(resources: Record<string, string[]>): string {
  return Object.keys(resources)
    .sort()
    .flatMap((kind) => [`${kind} (${resources[kind]!.length})`, ...[...resources[kind]!].sort().map((name) => `  ${name}`)])
    .join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const deployed = (process.env.ENV ?? "local") === "cloudflare";
  let path = GENERATED;
  if (deployed) {
    if (!process.env.NAME) {
      console.error("resources: say which stack - NAME=<stack name> ENV=cloudflare task resources");
      process.exit(1);
    }
    path = write(process.env.NAME, join(mkdtempSync(join(tmpdir(), "resources-")), "wrangler.json"), process.env);
  } else if (!existsSync(path)) {
    console.error("resources: there is no generated config yet - run `task generate`");
    process.exit(1);
  }
  const config = JSON.parse(readFileSync(path, "utf8")) as WranglerConfig;
  const resources = resourcesOf(config);
  console.log(`${config.name} - ${deployed ? "as deployed to Cloudflare" : "the local stack"}: ${Object.values(resources).flat().length} resources\n`);
  console.log(render(resources));
  if (deployed) console.log("\nIn the dashboard: https://dash.cloudflare.com/?to=/:account/workers/services/view/" + config.name);
}
