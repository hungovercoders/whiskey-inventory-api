// How `task resources` shows a stack (local/resources.ts).
import { expect, test } from "vitest";
import { render, resourcesOf } from "../local/resources.ts";
import type { WranglerConfig } from "../scripts/wrangler-config.ts";

const config = {
  name: "beers-prod",
  main: "src/worker.ts",
  vars: {},
  d1_databases: [{ binding: "DB", database_name: "beers-prod", migrations_dir: "migrations" }],
  queues: { producers: [{ binding: "EVENTS", queue: "beers-prod-events" }], consumers: [{ queue: "beers-prod-messages", dead_letter_queue: "beers-prod-messages-dlq" }] },
  ratelimits: [{ name: "RATE_LIMIT_V0", namespace_id: "1", simple: { limit: 100, period: 60 } }],
} as WranglerConfig;

test("a stack is its Worker and everything the config binds it to, a queue named once however it is used", () => {
  expect(resourcesOf(config)).toEqual({
    worker: ["beers-prod"],
    d1: ["beers-prod (binding DB)"],
    queues: ["beers-prod-events", "beers-prod-messages", "beers-prod-messages-dlq"],
    "rate limits": ["RATE_LIMIT_V0: 100 requests in 60s"],
  });
});

test("resources are listed under their kind, kinds and resources in order", () => {
  expect(render({ worker: ["b"], queues: ["b-queue", "a-queue"] })).toBe("queues (2)\n  a-queue\n  b-queue\nworker (1)\n  b");
});
