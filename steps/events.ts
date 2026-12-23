// What scenarios about published events share: waiting for an event the API
// published, and making sure nothing was. Every event the API publishes while
// the scenarios run is read from the outbox's record of what was sent and held
// to the contract, whether or not a step looked at it.
import { After, AfterAll, Before } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { query } from "../local/db.ts";
import { asyncOperations } from "../src/generated/async-operations.ts";
import { type CloudEvent, events } from "../src/lib/cloudevents.ts";
import { eventually } from "./world.ts";

// A step file imports this harness and never src/; the type of what it is handed comes with it.
export type { CloudEvent };

const publishes = (asyncOperations as readonly { action: string }[]).some((operation) => operation.action === "send");

/** Every type a scenario saw published, and every event's id, for the gates that follow the run. */
const seen = new Set<string>();
const ids = new Set<string>();
/** When the scenario began: an event is this scenario's if it happened since. */
let began = Date.now();

/** Every event published since the scenario began, oldest first: on the events queue, and marked so in the outbox. */
export async function published(since = began): Promise<CloudEvent[]> {
  const rows = await query<{ event: string }>("select event from outbox where published_at is not null order by seq");
  const found = rows.map((row) => JSON.parse(row.event) as CloudEvent).filter((event) => Date.parse(event.time) >= since);
  for (const event of found) {
    seen.add(event.type);
    ids.add(event.id);
  }
  return found;
}

/**
 * Wait for an event of a type to be published, and return it - the latest,
 * if there are several. `where` picks among them: (event) => event.subject === id.
 */
export function eventPublished(type: string, where: (event: CloudEvent) => boolean = () => true, { timeout = 15_000 } = {}): Promise<CloudEvent> {
  return eventually(
    async () => {
      const matching = (await published()).filter((event) => event.type === type && where(event));
      assert.ok(matching.length > 0, `no ${type} event was published`);
      return matching.at(-1)!;
    },
    { timeout },
  );
}

/** Wait until nothing is left waiting in the outbox: every event written so far has been dealt with. */
export async function forwarded({ timeout = 15_000 } = {}): Promise<void> {
  await eventually(
    async () => {
      const [{ waiting } = { waiting: 0 }] = await query<{ waiting: number }>("select count(*) as waiting from outbox where published_at is null and set_aside_at is null");
      assert.equal(waiting, 0, "events are still waiting in the outbox");
    },
    { timeout },
  );
}

/** Assert that nothing of a type was published. Absence can only be shown by waiting: for the outbox to empty. */
export async function noEventPublished(type: string, where: (event: CloudEvent) => boolean = () => true): Promise<void> {
  await forwarded();
  const matching = (await published()).filter((event) => event.type === type && where(event));
  assert.deepEqual(matching, [], `a ${type} event was published`);
}

const held = (found: CloudEvent[]) => {
  for (const event of found) assert.deepEqual(events.wrongWith(event), [], `the published ${event.type} event broke the contract:\n  ${JSON.stringify(event)}`);
};

Before(function () {
  began = Date.now();
});

// Everything published during the scenario is what the contract says it is.
// The next scenario empties the database, so this one's events are read first.
After(async function () {
  if (!publishes) return;
  await forwarded();
  held(await published());
});

AfterAll(function () {
  mkdirSync(".local", { recursive: true });
  // Which events they were, for a gate that follows them further than the queue.
  writeFileSync(".local/event-ids-published.json", JSON.stringify([...ids]) + "\n");
  writeFileSync(".local/events-published.json", JSON.stringify([...seen].sort(), null, 2) + "\n");
});
