// The forwarder: every event an operation wrote to the outbox is put on the
// events queue - and on each subscriber's queue the stack is bound to - and
// then marked published. A queue has one consumer, so each subscriber has a
// queue of its own; the CloudEvent is the message, as JSON.
//
// It runs once a request or a batch of messages that may have written has
// been answered, and every minute from the schedule, which catches whatever
// that missed. Only one runs at a time, so events leave in the order they
// were written.
//
// Two kinds of failure, told apart:
// - a queue will never take this event (it is malformed, or too large): it
//   is set aside with the reason, and the ones behind it carry on;
// - anything that may pass (a queue is throttling or down): the forwarder
//   stops there, and the next run starts again from that event. Events stay
//   in order and none is set aside for a fault that is not its own.
import { env } from "cloudflare:workers";
import type { CloudEvent } from "./cloudevents.ts";
import { db } from "./d1.ts";
import { createLogger } from "./log.ts";

/** An event waiting in the outbox. */
export type Waiting = { seq: number; id: string; event: string };

/** What the forwarder needs from outside itself; a test supplies its own. */
export type Dependencies = {
  /** Only one forwarder at a time: the lease this run holds, or undefined if another is running. */
  acquire: () => Promise<string | undefined>;
  release: (lease: string) => Promise<void>;
  /** The next events to publish, in the order they were written. */
  waiting: (limit: number) => Promise<Waiting[]>;
  /** Put the event on every queue; throw `Unpublishable` if a queue will never take it, anything else if it may yet. */
  publish: (event: CloudEvent) => Promise<void>;
  /** The event is on every queue. */
  published: (seq: number) => Promise<void>;
  /** Keep an event that could not be published, with why, out of the way of the ones behind it. */
  setAside: (seq: number, reason: string) => Promise<void>;
  /** It may pass: note what happened, for whoever looks at the outbox. */
  failed: (seq: number, error: string) => Promise<void>;
};

/**
 * Where else every published event goes, before the queues: a component adds
 * its own (src/worker.ts). One that throws stops the event there, to be tried
 * again, so an event is never on a queue and missing from a sink.
 */
export const sinks: ((event: CloudEvent) => Promise<void>)[] = [];

/** A queue will never take this event, however often it is offered. */
export class Unpublishable extends Error {}

/** The largest message a queue takes, in bytes, less room for how it is carried. */
const LARGEST = 120_000;
/** How long one run may hold the lease, in seconds: longer than any run takes. */
const LEASE = 30;
const BATCH = 50;

/** The queues events go to: the stack's own (EVENTS) and each subscriber's (EVENTS_<n>). */
function queues(): Queue[] {
  return Object.entries(env as unknown as Record<string, unknown>)
    .filter(([name]) => /^EVENTS(_\d+)?$/.test(name))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, queue]) => queue as Queue);
}

const now = () => Math.floor(Date.now() / 1000);

const defaults: Dependencies = {
  async acquire() {
    // Each run's lease is its own: one isolate runs many at once, and only the holder may give a lease up.
    const holder = crypto.randomUUID();
    // Free, or left by a run that died: one statement, so two runs cannot both take it.
    const taken = await db()
      .prepare(
        `insert into forwarder_lease (id, holder, until) values (1, ?1, ?2)
         on conflict (id) do update set holder = excluded.holder, until = excluded.until where forwarder_lease.until < ?3
         returning holder`,
      )
      .bind(holder, now() + LEASE, now())
      .first<{ holder: string }>();
    return taken?.holder === holder ? holder : undefined;
  },
  async release(lease) {
    await db().prepare("delete from forwarder_lease where id = 1 and holder = ?").bind(lease).run();
  },
  async waiting(limit) {
    return (await db().prepare("select seq, id, event from outbox where published_at is null and set_aside_at is null order by seq limit ?").bind(limit).all<Waiting>()).results;
  },
  async publish(event) {
    const body = JSON.stringify(event);
    if (new TextEncoder().encode(body).length > LARGEST) throw new Unpublishable(`the event is larger than a queue takes (${LARGEST} bytes)`);
    for (const sink of sinks) await sink(event);
    for (const queue of queues()) await queue.send(event, { contentType: "json" });
  },
  async published(seq) {
    await db().prepare("update outbox set published_at = ?, last_error = null where seq = ?").bind(new Date().toISOString(), seq).run();
  },
  async setAside(seq, reason) {
    await db().prepare("update outbox set set_aside_at = ?, reason = ? where seq = ?").bind(new Date().toISOString(), (reason || "no reason was given").slice(0, 1000), seq).run();
  },
  async failed(seq, error) {
    await db().prepare("update outbox set attempts = attempts + 1, last_error = ? where seq = ?").bind(error.slice(0, 1000), seq).run();
  },
};

/** The event an outbox row holds, or why it holds none. */
function eventOf(row: Waiting): CloudEvent {
  let event: Partial<CloudEvent> | undefined;
  try {
    event = JSON.parse(row.event) as Partial<CloudEvent>;
  } catch (error) {
    throw new Unpublishable(`the outbox row cannot be read: ${(error as Error).message}`);
  }
  if (!event || typeof event.type !== "string" || typeof event.source !== "string") throw new Unpublishable("the outbox row holds no event");
  return event as CloudEvent;
}

export function createForwarder(given: Partial<Dependencies> = {}) {
  const { acquire, release, waiting, publish, published, setAside, failed } = { ...defaults, ...given };

  /** Publish what waits, oldest first. False if it had to stop at an event that may yet pass. */
  async function drain(): Promise<boolean> {
    for (;;) {
      const rows = await waiting(BATCH);
      if (rows.length === 0) return true;
      for (const row of rows) {
        let event: CloudEvent | undefined;
        try {
          try {
            event = eventOf(row);
            await publish(event);
            await published(row.seq);
            // Its line is in the trace the event carries, as the event is.
            createLogger({ event_id: row.id, event_type: event.type }, event.traceparent).info("event", { outcome: "published" });
          } catch (error) {
            if (!(error instanceof Unpublishable)) throw error;
            await setAside(row.seq, error.message);
            createLogger({ event_id: row.id, event_type: event?.type }, event?.traceparent).error("event", { outcome: "set_aside", error });
          }
        } catch (error) {
          // It may pass. Nothing is dropped, and nothing behind it overtakes it.
          createLogger({ event_id: row.id, event_type: event?.type }, event?.traceparent).error("event", { outcome: "retrying", error });
          await failed(row.seq, (error as Error).message).catch(() => {});
          return false;
        }
      }
    }
  }

  /** Put every event waiting in the outbox on the queues. Safe to call at any time, from anywhere. */
  return async function forward(): Promise<void> {
    for (;;) {
      const lease = await acquire();
      if (lease === undefined) return;
      let emptied: boolean;
      try {
        emptied = await drain();
      } finally {
        await release(lease);
      }
      // An event written while this run was finishing found the lease taken: it is this run's to see off.
      if (!emptied || (await waiting(1)).length === 0) return;
    }
  };
}

/** How long a published event is kept as the record of what was sent, in days: EVENT_LOG_DAYS, or 7. */
export async function forgetPublished(days = Number(process.env.EVENT_LOG_DAYS ?? 7)): Promise<void> {
  await db().prepare("delete from outbox where published_at is not null and published_at < ?").bind(new Date(Date.now() - days * 86_400_000).toISOString()).run();
}

/** For the alerts (src/lib/alerts.ts): events that have waited over five minutes to be published, and events set aside. */
export async function outboxCheck(): Promise<{ name: string; detail: string }[]> {
  const late = new Date(Date.now() - 5 * 60_000).toISOString();
  const row = await db()
    .prepare("select sum(published_at is null and set_aside_at is null and written_at < ?) as waiting, sum(set_aside_at is not null) as aside, max(last_error) as error from outbox")
    .bind(late)
    .first<{ waiting: number | null; aside: number | null; error: string | null }>();
  return [
    ...(row?.waiting ? [{ name: "outbox-age", detail: `${row.waiting} events have waited over five minutes to be published${row.error ? `: ${row.error}` : ""}` }] : []),
    ...(row?.aside ? [{ name: "events-unpublished", detail: `${row.aside} events could not be published and were set aside` }] : []),
  ];
}
