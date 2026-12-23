// The Wrangler config that runs and deploys is the skeleton's with what the
// contracts and the stack's name decide written in (scripts/wrangler-config.ts).
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { expect, test } from "vitest";
import { configFor, namespaceId, rateLimits, type WranglerConfig } from "../scripts/wrangler-config.ts";

const skeleton = parse(readFileSync("wrangler.jsonc", "utf8"), [], { allowTrailingComma: true }) as WranglerConfig;
const limited = (requests: number, period_seconds: number) => ({ "x-rate-limit": { requests, period_seconds } });

test("the stack's name names the Worker, its database and its logs", () => {
  const config = configFor("beers-prod", "src/generated/wrangler.json", skeleton, []);
  expect(config.name).toBe("beers-prod");
  expect(config.d1_databases[0]).toMatchObject({ binding: "DB", database_name: "beers-prod" });
  expect(config.vars.SERVICE_NAME).toBe("beers-prod");
  expect(config.ratelimits).toBeUndefined();
});

test("paths are written from where the config will be", () => {
  const config = configFor("api-local", "src/generated/wrangler.json", skeleton, []);
  expect(config.main).toBe("../worker.ts");
  expect(config.d1_databases[0]!.migrations_dir).toBe("../../migrations");
  expect(configFor("x", ".local/deploy/x/wrangler.json", skeleton, []).main).toBe("../../../src/worker.ts");
});

test("each major with a rate limit has a binding the router finds by its major", () => {
  const limits = rateLimits("beers-prod", [{ major: 0, document: limited(100, 60) }, { major: 1, document: {} }, { major: 2, document: limited(5, 10) }]);
  expect(limits.map((limit) => [limit.name, limit.simple])).toEqual([
    ["RATE_LIMIT_V0", { limit: 100, period: 60 }],
    ["RATE_LIMIT_V2", { limit: 5, period: 10 }],
  ]);
});

test("a stack's rate limit counters are its own: no two stacks or majors share a namespace", () => {
  expect(namespaceId("beers-prod", 0)).toBe(namespaceId("beers-prod", 0));
  expect(new Set([namespaceId("beers-prod", 0), namespaceId("beers-prod", 1), namespaceId("beers-dev", 0)]).size).toBe(3);
  expect(namespaceId("beers-prod", 0)).toMatch(/^[1-9][0-9]*$/);
});

test("a deployment's settings are the skeleton's vars, given under their own names - and nothing else", () => {
  const config = configFor("beers-prod", "x/wrangler.json", skeleton, [], { JWT_ISSUER: "https://issuer.example/", SERVICE_NAME: "other", HOME: "/root" });
  expect(config.vars.JWT_ISSUER).toBe("https://issuer.example/");
  expect(config.vars.SERVICE_NAME).toBe("beers-prod");
  expect(config.vars).not.toHaveProperty("HOME");
});

test("everything the stack is bound to is named after it, and only locally is a message hurried", () => {
  const queued = { ...skeleton, queues: { producers: [{ binding: "MESSAGES", queue: "api-local-messages" }], consumers: [{ queue: "api-local-messages", max_batch_timeout: 5, retry_delay: 30, dead_letter_queue: "api-local-messages-dlq" }] } };
  const deployed = configFor("beers-prod", "x/wrangler.json", queued, []);
  expect(deployed.queues).toEqual({ producers: [{ binding: "MESSAGES", queue: "beers-prod-messages" }], consumers: [{ queue: "beers-prod-messages", max_batch_timeout: 5, retry_delay: 30, dead_letter_queue: "beers-prod-messages-dlq" }] });
  expect(configFor("api-local", "x/wrangler.json", queued, []).queues!.consumers![0]).toMatchObject({ queue: "api-local-messages", max_batch_timeout: 1, retry_delay: 1 });
});

test("each subscriber's queue is one more the events go to, named as its owner named it", () => {
  const publishing = { ...skeleton, queues: { producers: [{ binding: "EVENTS", queue: "api-local-events" }] } };
  expect(configFor("beers-prod", "x/wrangler.json", publishing, [], {}, ["billing-beer-events", "search-indexer"]).queues!.producers).toEqual([
    { binding: "EVENTS", queue: "beers-prod-events" },
    { binding: "EVENTS_1", queue: "billing-beer-events" },
    { binding: "EVENTS_2", queue: "search-indexer" },
  ]);
  // An API that publishes nothing has nobody to send to.
  expect(configFor("beers-prod", "x/wrangler.json", { ...skeleton, queues: { producers: [] } }, [], {}, ["billing-beer-events"]).queues!.producers).toEqual([]);
});
