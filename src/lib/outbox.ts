// The outbox: how an operation publishes. An event is not sent; it is written
// to the database in the same batch as the operation's own data, so either
// both happen or neither does - never an event for a write that failed, never
// a write whose event was lost. The forwarder (src/lib/forwarder.ts) then puts
// it on the events queue.
//
//   const event = beer_created({ beer_id, name }, beer_id);      // src/generated/events.ts
//   await db().batch([yourWrite, outbox(event)]);
//
// A write that only happens if the data is still as it was read - an update
// `where version = ?` - changes no row when it is not. Its event must not be
// written then either:
//
//   await db().batch([conditionalWrite, outbox(event, { ifChanged: true })]);
import type { CloudEvent } from "./cloudevents.ts";
import { db } from "./d1.ts";

export type OutboxOptions = {
  /** Write the event only if the statement just before it in the batch changed a row. */
  ifChanged?: boolean;
};

/**
 * The statement that publishes an event: one of the batch that makes the
 * change the event is about. Make the event with its function in
 * src/generated/events.ts, which holds it to the contract first.
 */
export function outbox(event: CloudEvent, { ifChanged = false }: OutboxOptions = {}): D1PreparedStatement {
  return db()
    .prepare(`insert into outbox (id, type, event, written_at) select ?, ?, ?, ?${ifChanged ? " where changes() > 0" : ""}`)
    .bind(event.id, event.type, JSON.stringify(event), new Date().toISOString());
}
