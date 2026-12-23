// The queue consumer. The skeleton does what is the same for every message:
// it reads each one as the CloudEvent the contract says this API accepts,
// makes sure a message delivered twice takes effect once, hands it to the
// operation's own function in src/consumers/, and tells the queue which
// messages of a batch to offer again. What a message means is yours.
//
// A message that fails is offered again by the queue, as its consumer is
// configured (wrangler.jsonc); one it gives up on goes to the dead-letter
// queue, which this Worker also reads. Every message put aside - by the queue,
// or here because it can never succeed - is kept in the dead_letters table
// with why, where `task dlq:peek` reads it and `task dlq:redrive` takes it from.
import { asyncOperations } from "../generated/async-operations.ts";
import { type CloudEvent, InvalidEvent, events } from "./cloudevents.ts";
import { db } from "./d1.ts";
import { createLogger, type Logger } from "./log.ts";
import { withTrace } from "./trace.ts";

/** A message that has already passed contract validation. */
export type MessageContext<Event extends CloudEvent = CloudEvent> = {
  event: Event;
  /** Writes structured lines that carry this message's id, type and trace. */
  log: Logger;
};
/**
 * Throw this from a consumer for a message that is valid by the contract but
 * can never be accepted - it names something that does not exist, say. It is
 * put aside at once, with the reason, instead of being offered again until
 * the queue gives up on it.
 */
export class Rejected extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "Rejected";
  }
}

export type Consumer<Event extends CloudEvent = CloudEvent> = (context: MessageContext<Event>) => Promise<void>;
/** Each `receive` operation of the contract, by name. Generated: src/generated/consumers.ts. */
export type Consumers = Record<string, Consumer<never> | undefined>;

/** What the consumer reads of a message the queue delivers. */
export type Delivery = { id: string; attempts: number; body: unknown };

/** What the consumer needs from outside itself; a test supplies its own. */
export type Dependencies = {
  /** The CloudEvent a message is, or InvalidEvent. */
  parse: (body: unknown) => CloudEvent;
  /** The `receive` operation that handles a type. */
  operationFor: (type: string) => string | undefined;
  claims: Claims;
  /** Put a message aside, with why: one that can never succeed, or one the queue gave up on. */
  deadLetter: (message: Delivery, reason: string | undefined) => Promise<void>;
};

/**
 * One message, once. A message is claimed before it is handled and the claim
 * is kept when handling succeeds, so a second delivery finds it and stops.
 */
export type Claims = {
  /** "claimed" to go ahead; "done" if it was handled before; "busy" if another delivery is handling it now. */
  claim: (key: string) => Promise<"claimed" | "done" | "busy">;
  complete: (key: string) => Promise<void>;
  /** Handling failed: give the claim up, so the next delivery can try. */
  release: (key: string) => Promise<void>;
};

const DAY = 24 * 60 * 60;
/** How long a handled message is remembered. A queue keeps a message at most 14 days, so none can outlive it. */
const REMEMBER = 14 * DAY;

/**
 * Claims kept in the database (migrations/0000_consume.sql). `lease` is how
 * long one delivery may hold a claim, in seconds: longer than any delivery
 * can run. A claim left by one that died is free after that.
 */
export function databaseClaims(lease = 60): Claims {
  const now = () => Math.floor(Date.now() / 1000);
  // Each claim this isolate holds is its own: only its holder may keep or drop it.
  const held = new Map<string, string>();
  return {
    async claim(key) {
      const holder = crypto.randomUUID();
      // Free, or left by a delivery that died before it could give it up: one statement, so two deliveries cannot both take it.
      const taken = await db()
        .prepare(
          `insert into message_claims (key, state, holder, lease_until, expires_at) values (?1, 'handling', ?2, ?3, ?4)
           on conflict (key) do update set holder = excluded.holder, lease_until = excluded.lease_until
           where message_claims.state = 'handling' and message_claims.lease_until < ?5
           returning holder`,
        )
        .bind(key, holder, now() + lease, now() + REMEMBER, now())
        .first<{ holder: string }>();
      if (taken?.holder === holder) {
        held.set(key, holder);
        return "claimed";
      }
      const existing = await db().prepare("select state from message_claims where key = ?").bind(key).first<{ state: string }>();
      return existing?.state === "done" ? "done" : "busy";
    },
    async complete(key) {
      await db().prepare("update message_claims set state = 'done', holder = null, lease_until = null where key = ? and state = 'handling' and holder = ?").bind(key, held.get(key) ?? "").run();
      held.delete(key);
    },
    async release(key) {
      await db().prepare("delete from message_claims where key = ? and state = 'handling' and holder = ?").bind(key, held.get(key) ?? "").run();
      held.delete(key);
    },
  };
}

/** A message's body as it arrived, as text: what a dead letter keeps, and what is sent again when it is redriven. */
const textOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

async function keepDeadLetter(message: Delivery, reason: string | undefined): Promise<void> {
  await db()
    .prepare("insert into dead_letters (at, reason, attempts, body) values (?, ?, ?, ?)")
    .bind(new Date().toISOString(), reason?.slice(0, 1000) ?? null, message.attempts, textOf(message.body))
    .run();
}

// Generated from the contract; empty, and so of no particular shape, when the API accepts nothing.
const operationTable = asyncOperations as readonly { id: string; action: string; messages: readonly { type?: string }[] }[];

const defaults: Dependencies = {
  parse: (body) => events.parse(body),
  operationFor: (type) => operationTable.find((operation) => operation.action === "receive" && operation.messages.some((message) => message.type === type))?.id,
  claims: databaseClaims(),
  deadLetter: keepDeadLetter,
};

async function retried<T>(attempt: () => Promise<T>, tries = 3): Promise<T> {
  for (let remaining = tries; ; remaining--) {
    try {
      return await attempt();
    } catch (error) {
      if (remaining <= 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** The queue a batch came from is the dead-letter queue: what is on it was given up on. */
export const isDeadLetterQueue = (queue: string) => queue.endsWith("-dlq");

/** The part of a batch the consumer uses; a test makes its own. */
export type Batch = { queue: string; messages: readonly (Delivery & { ack(): void; retry(): void })[] };

export function createConsumer(consumers: Consumers, given: Partial<Dependencies> = {}): (batch: Batch) => Promise<void> {
  const { parse, operationFor, claims, deadLetter } = { ...defaults, ...given };

  /** True when the message is dealt with: handled, a duplicate, or put aside. False to have it offered again. */
  async function handle(message: Delivery): Promise<boolean> {
    const started = Date.now();
    const base = { message_id: message.id, receive_count: message.attempts };
    let event: CloudEvent;
    try {
      // Also carries on the trace the message came with.
      event = parse(message.body);
    } catch (error) {
      if (!(error instanceof InvalidEvent)) throw error;
      // It can never succeed, so offering it again would only delay the answer.
      await deadLetter(message, error.message);
      createLogger(base).warn("message", { outcome: "dead_lettered", reason: error.message });
      return true;
    }
    const operation = operationFor(event.type);
    const log = createLogger({ ...base, event_id: event.id, event_type: event.type, operation_id: operation });
    const consumer = operation === undefined ? undefined : (consumers[operation] as Consumer | undefined);
    if (!consumer) {
      await deadLetter(message, `no consumer for ${event.type}`);
      log.error("message", { outcome: "dead_lettered", reason: "the contract accepts this type but nothing handles it" });
      return true;
    }
    // A CloudEvent's id is unique for its source.
    const key = `${event.source}#${event.id}`;
    const claim = await claims.claim(key);
    if (claim !== "claimed") {
      log.info("message", { outcome: claim === "done" ? "duplicate" : "busy" });
      return claim === "done";
    }
    try {
      await consumer({ event, log });
    } catch (error) {
      if (error instanceof Rejected) {
        await deadLetter(message, error.reason);
        // Not remembered as handled: redriven once its cause is fixed, it is tried again.
        await claims.release(key);
        log.warn("message", { outcome: "dead_lettered", reason: error.reason, duration_ms: Date.now() - started });
        return true;
      }
      await claims.release(key);
      log.error("message", { outcome: "failed", error, duration_ms: Date.now() - started });
      return false;
    }
    // The message has taken effect. Whatever happens now it is not offered
    // again: failing to record that must not make it take effect twice.
    try {
      await retried(() => claims.complete(key));
    } catch (error) {
      log.error("the message was handled but could not be recorded as handled; a later delivery of it would be handled again", { error });
    }
    log.info("message", { outcome: "handled", duration_ms: Date.now() - started });
    return true;
  }

  return async (batch) => {
    for (const message of batch.messages) {
      // Each message in a trace of its own: the one it came with, or a new one.
      const dealtWith = await withTrace(undefined, async () => {
        if (isDeadLetterQueue(batch.queue)) {
          // The queue offered it as often as it is configured to and it was never handled.
          await deadLetter(message, undefined);
          createLogger({ message_id: message.id, receive_count: message.attempts }).error("message", { outcome: "dead_lettered", reason: "the queue gave up offering it" });
          return true;
        }
        return handle(message);
      }).catch((error) => {
        createLogger({ message_id: message.id }).error("message", { outcome: "failed", error });
        return false;
      });
      if (dealtWith) message.ack();
      else message.retry();
    }
  };
}

/** For the alerts (src/lib/alerts.ts): messages have been put aside and nobody has dealt with them. */
export async function deadLetterCheck(): Promise<{ name: string; detail: string }[]> {
  const row = await db().prepare("select count(*) as count, min(at) as oldest from dead_letters").first<{ count: number; oldest: string | null }>();
  return row && row.count > 0 ? [{ name: "dead-letters", detail: `${row.count} messages have been put aside, the oldest at ${row.oldest}` }] : [];
}
