// The forwarder (src/lib/forwarder.ts), with an outbox and queues of the test's own.
import { afterEach, expect, test, vi } from "vitest";
import type { CloudEvent } from "../src/lib/cloudevents.ts";
import { createForwarder, Unpublishable, type Waiting } from "../src/lib/forwarder.ts";

afterEach(() => vi.restoreAllMocks());
const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
};

const TRACE = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const event = (id: string, extra: Partial<CloudEvent> = {}): CloudEvent => ({ specversion: "1.0", id, source: "/beers", type: "com.example.catalogue.beer.created.v1", time: "2026-01-01T00:00:00Z", traceparent: TRACE, data: { name: id }, ...extra });

function setup(publish: (event: CloudEvent) => Promise<void> | void = () => {}) {
  const outbox: (Waiting & { state: "waiting" | "published" | "set_aside"; reason?: string; error?: string })[] = [];
  const sent: string[] = [];
  let held: string | undefined;
  let runs = 0;
  const write = (...events: (CloudEvent | string)[]) => {
    for (const given of events) outbox.push({ seq: outbox.length + 1, id: typeof given === "string" ? `raw-${outbox.length}` : given.id, event: typeof given === "string" ? given : JSON.stringify(given), state: "waiting" });
  };
  const row = (seq: number) => outbox.find((candidate) => candidate.seq === seq)!;
  const forward = createForwarder({
    acquire: async () => (held ? undefined : (held = `run-${++runs}`)),
    release: async (lease) => {
      if (held === lease) held = undefined;
    },
    waiting: async (limit) => outbox.filter((candidate) => candidate.state === "waiting").slice(0, limit),
    publish: async (given) => {
      await publish(given);
      sent.push(given.id);
    },
    published: async (seq) => void (row(seq).state = "published"),
    setAside: async (seq, reason) => void Object.assign(row(seq), { state: "set_aside", reason }),
    failed: async (seq, error) => void (row(seq).error = error),
  });
  return { forward, write, outbox, sent, hold: () => (held = "another-run"), holder: () => held };
}

test("every event written is published, in the order it was written, and marked", async () => {
  quiet();
  const { forward, write, outbox, sent } = setup();
  write(event("e1"), event("e2"), event("e3"));
  await forward();
  expect(sent).toEqual(["e1", "e2", "e3"]);
  expect(outbox.map((row) => row.state)).toEqual(["published", "published", "published"]);
});

test("more events than one read takes are all published", async () => {
  quiet();
  const { forward, write, sent } = setup();
  write(...Array.from({ length: 120 }, (_, at) => event(`e${at}`)));
  await forward();
  expect(sent).toHaveLength(120);
});

test("an event a queue will never take is set aside with why, and the ones behind it carry on", async () => {
  quiet();
  const { forward, write, outbox, sent } = setup((given) => {
    if (given.id === "big") throw new Unpublishable("the event is larger than a queue takes");
  });
  write(event("e1"), event("big"), "not json", JSON.stringify({ id: "no-type" }), event("e5"));
  await forward();
  expect(sent).toEqual(["e1", "e5"]);
  expect(outbox.map((row) => [row.state, row.reason])).toEqual([
    ["published", undefined],
    ["set_aside", "the event is larger than a queue takes"],
    ["set_aside", expect.stringContaining("cannot be read")],
    ["set_aside", "the outbox row holds no event"],
    ["published", undefined],
  ]);
});

test("a fault that may pass stops the run there: nothing is dropped and nothing overtakes", async () => {
  quiet();
  let down = true;
  const { forward, write, outbox, sent } = setup((given) => {
    if (given.id === "e2" && down) throw new Error("the queue is throttling");
  });
  write(event("e1"), event("e2"), event("e3"));
  await forward();
  expect(sent).toEqual(["e1"]);
  expect(outbox.map((row) => row.state)).toEqual(["published", "waiting", "waiting"]);
  expect(outbox[1]!.error).toBe("the queue is throttling");
  // The next run starts again from it.
  down = false;
  await forward();
  expect(sent).toEqual(["e1", "e2", "e3"]);
});

test("only one forwarder runs at a time, so events cannot leave out of order", async () => {
  quiet();
  const { forward, write, sent, hold } = setup();
  write(event("e1"));
  hold();
  await forward();
  expect(sent).toEqual([]);
});

test("runs that start together in one isolate each hold a lease of their own: the one that ran gives it up", async () => {
  quiet();
  const { forward, write, sent, holder } = setup();
  write(event("e1"), event("e2"));
  await Promise.all([forward(), forward(), forward()]);
  expect(sent).toEqual(["e1", "e2"]);
  expect(holder()).toBeUndefined();
});

test("an event written while a run was finishing is seen off by that run", async () => {
  quiet();
  let late = true;
  const context = setup(() => {
    // Written by a request that found the forwarder busy.
    if (late) {
      late = false;
      context.write(event("e2"));
    }
  });
  context.write(event("e1"));
  await context.forward();
  expect(context.sent).toEqual(["e1", "e2"]);
});

test("each event is logged in the trace it carries, with what became of it", async () => {
  const lines: Record<string, unknown>[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(JSON.parse(line)));
  vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(JSON.parse(line)));
  const { forward, write } = setup();
  write(event("e1"), "not json");
  await forward();
  expect(lines[0]).toMatchObject({ SeverityText: "INFO", Body: "event", TraceId: "4bf92f3577b34da6a3ce929d0e0e4736", Attributes: { event_id: "e1", outcome: "published" } });
  expect(lines[1]).toMatchObject({ SeverityText: "ERROR", Attributes: { outcome: "set_aside" } });
});
