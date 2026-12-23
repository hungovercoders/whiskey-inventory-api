// The queue consumer (src/lib/consumer.ts), with a contract, a table of
// claims and a place for dead letters of the test's own.
import { afterEach, expect, test, vi } from "vitest";
import { type CloudEvent, InvalidEvent } from "../src/lib/cloudevents.ts";
import { type Claims, type Consumers, createConsumer, type Delivery, Rejected } from "../src/lib/consumer.ts";

afterEach(() => vi.restoreAllMocks());

const TYPE = "com.example.catalogue.beer.rated.v1";
const event = (id: string, extra: Partial<CloudEvent> = {}): CloudEvent => ({ specversion: "1.0", id, source: "/taproom", type: TYPE, time: "2026-01-01T00:00:00Z", data: { score: 5 }, ...extra });
const message = (id: string, body: unknown, attempts = 1): Delivery => ({ id, body, attempts });

// Claims as the database keeps them, in memory.
function memoryClaims() {
  const state = new Map<string, "handling" | "done">();
  const claims: Claims = {
    claim: async (key) => (state.get(key) === "done" ? "done" : state.get(key) === "handling" ? "busy" : (state.set(key, "handling"), "claimed")),
    complete: async (key) => void state.set(key, "done"),
    release: async (key) => void state.delete(key),
  };
  return { claims, state };
}

function setup(handle: (event: CloudEvent) => Promise<void> | void = () => {}) {
  const handled: CloudEvent[] = [];
  const deadLettered: { id: string; reason: string | undefined }[] = [];
  const memory = memoryClaims();
  const consumers: Consumers = {
    record_rating: async ({ event }) => {
      await handle(event);
      handled.push(event);
    },
  };
  const handler = createConsumer(consumers, {
    parse: (body) => {
      let parsed: CloudEvent;
      try {
        parsed = (typeof body === "string" ? JSON.parse(body) : body) as CloudEvent;
      } catch {
        throw new InvalidEvent("the message is not JSON");
      }
      if (parsed.type !== TYPE && parsed.type !== "com.example.catalogue.beer.unhandled.v1") throw new InvalidEvent(`"${parsed.type}" is not a message this API's contract says it accepts`);
      return parsed;
    },
    operationFor: (type) => (type === TYPE ? "record_rating" : type.includes("unhandled") ? "nobody_home" : undefined),
    claims: memory.claims,
    deadLetter: async (given, reason) => void deadLettered.push({ id: given.id, reason }),
  });
  /** Hand the consumer a batch; the ids of the messages it asks to be offered again. */
  const run = async (...messages: Delivery[]) => runOn("beers-messages", ...messages);
  const runOn = async (queue: string, ...messages: Delivery[]) => {
    const outcome = new Map<string, "ack" | "retry">();
    await handler({ queue, messages: messages.map((given) => ({ ...given, ack: () => void outcome.set(given.id, "ack"), retry: () => void outcome.set(given.id, "retry") })) });
    // Every message is told one or the other: none is left for the queue to decide.
    expect([...outcome.keys()]).toEqual(messages.map((given) => given.id));
    return messages.filter((given) => outcome.get(given.id) === "retry").map((given) => given.id);
  };
  return { run, runOn, handled, deadLettered, ...memory };
}
const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
};

test("a message is handed to its operation and accepted", async () => {
  quiet();
  const { run, handled, state } = setup();
  expect(await run(message("m1", event("e1")))).toEqual([]);
  expect(handled.map((given) => given.id)).toEqual(["e1"]);
  expect(state.get("/taproom#e1")).toBe("done");
});

test("a message arrives as the event itself or as its text, and is read the same", async () => {
  quiet();
  const { run, handled } = setup();
  expect(await run(message("m1", event("e1")), message("m2", JSON.stringify(event("e2"))))).toEqual([]);
  expect(handled.map((given) => given.id)).toEqual(["e1", "e2"]);
});

test("a message delivered twice takes effect once", async () => {
  quiet();
  const { run, handled } = setup();
  expect(await run(message("m1", event("e1")))).toEqual([]);
  // Again, as a queue may: another message id, the same event.
  expect(await run(message("m2", event("e1")))).toEqual([]);
  expect(await run(message("m3", event("e1")), message("m4", event("e2")))).toEqual([]);
  expect(handled.map((given) => given.id)).toEqual(["e1", "e2"]);
  // The same id from another source is another event.
  expect(await run(message("m5", event("e1", { source: "/festival" })))).toEqual([]);
  expect(handled).toHaveLength(3);
});

test("one message that fails does not fail the batch it came in, and is offered again", async () => {
  quiet();
  let attempts = 0;
  const { run, handled, state } = setup((given) => {
    if (given.id === "bad" && attempts++ === 0) throw new Error("the database was busy");
  });
  expect(await run(message("m1", event("e1")), message("m2", event("bad")), message("m3", event("e3")))).toEqual(["m2"]);
  expect(handled.map((given) => given.id)).toEqual(["e1", "e3"]);
  // The claim was given up, so the next delivery can try - and this time succeeds.
  expect(state.has("/taproom#bad")).toBe(false);
  expect(await run(message("m2", event("bad"), 2))).toEqual([]);
  expect(handled.map((given) => given.id)).toEqual(["e1", "e3", "bad"]);
});

test("a message that can never succeed is put aside at once, with why, and not offered again", async () => {
  quiet();
  const { run, handled, deadLettered } = setup();
  expect(await run(message("m1", "not json"), message("m2", event("e2", { type: "com.example.other.thing.happened.v1" })), message("m3", event("e3")))).toEqual([]);
  expect(deadLettered).toEqual([
    { id: "m1", reason: "the message is not JSON" },
    { id: "m2", reason: '"com.example.other.thing.happened.v1" is not a message this API\'s contract says it accepts' },
  ]);
  expect(handled.map((given) => given.id)).toEqual(["e3"]);
});

test("a message its operation rejects is put aside at once, and tried again if it comes back", async () => {
  quiet();
  let exists = false;
  const { run, deadLettered, handled, state } = setup(() => {
    if (!exists) throw new Rejected("there is no such beer");
  });
  expect(await run(message("m1", event("e1")))).toEqual([]);
  expect(deadLettered).toEqual([{ id: "m1", reason: "there is no such beer" }]);
  expect(state.has("/taproom#e1")).toBe(false);
  // Redriven after what it named was added: it is handled, not skipped as a duplicate.
  exists = true;
  expect(await run(message("m2", event("e1")))).toEqual([]);
  expect(handled.map((given) => given.id)).toEqual(["e1"]);
});

test("a type the contract accepts but nothing handles is put aside, loudly", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { run, deadLettered } = setup();
  expect(await run(message("m1", event("e1", { type: "com.example.catalogue.beer.unhandled.v1" })))).toEqual([]);
  expect(deadLettered).toEqual([{ id: "m1", reason: "no consumer for com.example.catalogue.beer.unhandled.v1" }]);
  expect(JSON.parse(logged.mock.calls[0]![0] as string)).toMatchObject({ SeverityText: "ERROR", Attributes: { outcome: "dead_lettered" } });
});

test("a message another delivery is still handling is offered again later", async () => {
  quiet();
  const { run, state, handled } = setup();
  state.set("/taproom#e1", "handling");
  expect(await run(message("m1", event("e1")))).toEqual(["m1"]);
  expect(handled).toEqual([]);
});

test("a message that took effect is not offered again when recording that fails", async () => {
  quiet();
  const { run, handled, claims } = setup();
  claims.complete = async () => {
    throw new Error("the database was busy");
  };
  expect(await run(message("m1", event("e1")))).toEqual([]);
  expect(handled.map((given) => given.id)).toEqual(["e1"]);
});

test("what the queue gave up on arrives from the dead-letter queue, and is kept without being handled", async () => {
  quiet();
  const { runOn, handled, deadLettered } = setup();
  expect(await runOn("beers-messages-dlq", message("m1", event("e1"), 3))).toEqual([]);
  expect(handled).toEqual([]);
  expect(deadLettered).toEqual([{ id: "m1", reason: undefined }]);
});

test("every message is logged once, with what it was and what became of it, in a trace of its own", async () => {
  const lines: Record<string, unknown>[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(JSON.parse(line)));
  vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(JSON.parse(line)));
  const { run } = setup((given) => {
    if (given.id === "bad") throw new Error("boom");
  });
  await run(message("m1", event("e1")), message("m2", event("bad")), message("m3", event("e1")));
  const attributes = lines.map((line) => line.Attributes as Record<string, unknown>);
  expect(attributes.map((line) => [line.message_id, line.outcome])).toEqual([
    ["m1", "handled"],
    ["m2", "failed"],
    ["m3", "duplicate"],
  ]);
  expect(lines[0]).toMatchObject({ SeverityText: "INFO", Body: "message", Attributes: { event_id: "e1", event_type: TYPE, operation_id: "record_rating", receive_count: 1 } });
  expect(new Set(lines.map((line) => line.TraceId)).size).toBe(3);
  expect((attributes[1]!.error as { message: string }).message).toBe("boom");
});
