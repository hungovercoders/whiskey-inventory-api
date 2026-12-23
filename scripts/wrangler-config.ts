// The Wrangler config that runs and deploys: the skeleton's wrangler.jsonc
// with what the contracts and the owner decide written in. Nothing here is
// chosen by hand twice:
//   - the stack's name names the Worker and everything it is bound to
//   - a major's `x-rate-limit` is a rate limiting binding, RATE_LIMIT_V<N>
//   - each subscriber's queue in subscribers.json is one more the events go to
//   node scripts/wrangler-config.ts                 src/generated/wrangler.json, the local stack's (task generate)
//   node scripts/wrangler-config.ts <name> <file>   a deployed stack's (task deploy)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { parse } from "yaml";
import { type Contract, contracts } from "./contracts.ts";
import { ownerVars, repo } from "./owner.ts";
// component:data:start
import { locations, texts } from "./data.ts";
// component:data:end

export const LOCAL_NAME = "api-local";
export const GENERATED = "src/generated/wrangler.json";
export const SUBSCRIBERS = "subscribers.json";

type RateLimitBinding = { name: string; namespace_id: string; simple: { limit: number; period: number } };
export type WranglerConfig = {
  name: string;
  main: string;
  vars: Record<string, string>;
  d1_databases: { binding: string; database_name: string; database_id?: string; migrations_dir: string }[];
  ratelimits?: RateLimitBinding[];
  queues?: { producers?: Record<string, unknown>[]; consumers?: Record<string, unknown>[] };
  [key: string]: unknown;
};

/** Everything the stack is bound to is named after it: api-local-messages is <name>-messages. */
const NAMES = ["queue", "dead_letter_queue", "bucket_name"];
function named(value: unknown, name: string): unknown {
  if (Array.isArray(value)) return value.map((item) => named(item, name));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, NAMES.includes(key) && typeof inner === "string" ? inner.replace(new RegExp(`^${LOCAL_NAME}`), name) : named(inner, name)]));
}

type Limited = { "x-rate-limit"?: { requests?: number; period_seconds?: number } };

/**
 * A rate limiting namespace is an account-wide number the owner of the config
 * chooses; two Workers that name the same one share its counters. So each
 * stack's is made from its name and the major: the same every time, and its own.
 */
export function namespaceId(name: string, major: number): string {
  let hash = 2166136261;
  for (const char of `${name}/v${major}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return String(1_000_000 + (hash % 1_000_000_000));
}

/** The rate limiting bindings the HTTP contracts ask for: one for each major that has an x-rate-limit. */
export function rateLimits(name: string, majors: { major: number; document: Limited }[]): RateLimitBinding[] {
  return majors.flatMap(({ major, document }) => {
    const limit = document["x-rate-limit"];
    if (!limit?.requests || !limit.period_seconds) return [];
    return [{ name: `RATE_LIMIT_V${major}`, namespace_id: namespaceId(name, major), simple: { limit: limit.requests, period: limit.period_seconds } }];
  });
}

/** The config for the stack called `name`, to be written to `target`: paths are made relative to where it will be. */
export function configFor(name: string, target: string, skeleton: WranglerConfig, majors: { major: number; document: Limited }[], settings: Record<string, string | undefined> = {}, subscribers: string[] = []): WranglerConfig {
  const from = (path: string) => relative(dirname(resolve(target)), resolve(path));
  const limits = rateLimits(name, majors);
  const vars: Record<string, string> = { ...skeleton.vars, SERVICE_NAME: name };
  // The deployment's own settings: any var the skeleton has, given in the environment under its name.
  for (const key of Object.keys(skeleton.vars)) if (settings[key] !== undefined && key !== "SERVICE_NAME") vars[key] = settings[key]!;
  const { $schema: _, ...rest } = skeleton;
  const config: WranglerConfig = {
    ...(named(rest, name) as typeof rest),
    name,
    main: from(skeleton.main),
    vars,
    d1_databases: skeleton.d1_databases.map((database) => ({
      ...database,
      database_name: database.database_name.replace(LOCAL_NAME, name),
      migrations_dir: from(database.migrations_dir),
    })),
    ...(limits.length > 0 ? { ratelimits: limits } : {}),
  };
  // Locally a scenario should not wait as long as production would make a message wait:
  // a batch is handed over, and a failed message offered again, in a second.
  // What a request may cost: CPU_MS_LIMIT (10000) cuts a runaway one off. 0 leaves it off, as the free plan needs.
  const cpu = Number(settings.CPU_MS_LIMIT ?? 10_000);
  if (name !== LOCAL_NAME && cpu > 0) config.limits = { cpu_ms: cpu };
  // Each subscriber's queue is one more the forwarder sends every event to (src/lib/forwarder.ts).
  const publishes = config.queues?.producers?.some((producer) => producer.binding === "EVENTS");
  if (publishes) config.queues!.producers!.push(...subscribers.map((queue, at) => ({ binding: `EVENTS_${at + 1}`, queue })));
  if (name === LOCAL_NAME) for (const consumer of config.queues?.consumers ?? []) Object.assign(consumer, { max_batch_timeout: 1, ...("retry_delay" in consumer ? { retry_delay: 1 } : {}) });
  return config;
}

const read = (contract: Contract) => ({ major: contract.major, document: (parse(readFileSync(contract.path, "utf8")) ?? {}) as Limited });

/** Write the config for a stack, and say where. */
export function write(name = LOCAL_NAME, target = GENERATED, settings: Record<string, string | undefined> = {}): string {
  const skeleton = parseJsonc(readFileSync("wrangler.jsonc", "utf8"), [], { allowTrailingComma: true }) as WranglerConfig;
  // Queues of other services that are to be sent every event this API publishes: theirs, named as they are.
  const subscribers = existsSync(SUBSCRIBERS) ? ((JSON.parse(readFileSync(SUBSCRIBERS, "utf8")) as { queues?: string[] }).queues ?? []) : [];
  const config = configFor(name, target, skeleton, contracts("openapi").map(read), settings, subscribers);
  // component:data:start
  // The bucket the data contract says the events are kept in is the Worker's: its DATA binding.
  const { bucket } = locations(texts(), process.env.DATA_SERVER || "production");
  if (bucket) config.r2_buckets = [{ binding: "DATA", bucket_name: bucket }];
  // component:data:end
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(config, null, 2) + "\n");
  return target;
}

function owned(name: string): Record<string, string> {
  try {
    return ownerVars(name, repo());
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith("wrangler-config.ts")) {
  const [name, target] = process.argv.slice(2);
  if (name && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
    console.error(`"${name}" cannot name a Worker: lower case letters, digits and hyphens, at most 63, starting and ending with a letter or digit`);
    process.exit(1);
  }
  // A deployed stack says whose it is, and is not written until the owner has said.
  const settings = name ? { ...process.env, ...owned(name) } : {};
  console.log(`wrote ${write(name, target, settings)}`);
}
