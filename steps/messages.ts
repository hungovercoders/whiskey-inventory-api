// What scenarios about messages share: sending one to the API's queue as
// another service would, waiting for what follows, and reading what was put
// aside. Step definitions call these; add yours next to this file.
import { AfterAll, Before } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { admin } from "../local/admin.ts";
import { query, resetDatabase } from "../local/db.ts";
import { asyncOperations } from "../src/generated/async-operations.ts";
import type { CloudEvent } from "../src/lib/cloudevents.ts";
import { eventually } from "./world.ts";

type Receive = { id: string; action: string; messages: readonly { name: string; type?: string }[] };
const receives = (asyncOperations as readonly Receive[]).filter((operation) => operation.action === "receive");

/** Every receive operation a scenario delivered a message to, for `task consume:check`. */
const delivered = new Set<string>();

/**
 * A message as a sender would make it: the CloudEvent envelope around `data`,
 * for the one message the operation accepts. `overrides` replaces any part of
 * it - to send the same event twice, or one that breaks the contract.
 */
export function messageFor(operationId: string, data: unknown, overrides: Partial<CloudEvent> = {}): CloudEvent {
  const operation = receives.find((candidate) => candidate.id === operationId);
  assert.ok(operation, `${operationId} is not a receive operation in specs/contracts/asyncapi.v<N>.yaml`);
  const type = operation.messages[0]?.type;
  assert.ok(type, `${operationId} has no message with a type`);
  return { specversion: "1.0", id: randomUUID(), source: "/scenario", type, time: new Date().toISOString(), datacontenttype: "application/json", data, ...overrides };
}

/** Put a message on the queue. `body` is a CloudEvent, or anything at all for a message that should be refused. */
export async function deliver(operationId: string, body: unknown): Promise<void> {
  assert.ok(receives.some((operation) => operation.id === operationId), `${operationId} is not a receive operation in specs/contracts/asyncapi.v<N>.yaml`);
  await admin("/queues/send", { body });
  delivered.add(operationId);
}

/** Wait for something a message causes: the assertion is tried until it passes. Never sleep. */
export { eventually };

/**
 * Wait until every message sent so far has been dealt with, one way or
 * another: handled, found to be a duplicate, or put aside. Use it before
 * asserting that something did NOT happen - a duplicate that changed nothing.
 */
export async function settled(options?: { timeout?: number; every?: number }): Promise<void> {
  await eventually(async () => {
    const { sent, dealt_with } = await admin<{ sent: number; dealt_with: number }>("/queues/settled");
    assert.ok(dealt_with >= sent, `${sent - dealt_with} messages are still waiting on the queue or being handled`);
  }, options);
}

export type DeadLetter = { body: string; reason: string | undefined };

/** What has been put aside: every message that could never succeed, or that the queue gave up offering. Reading them takes nothing. */
export async function deadLetters(): Promise<DeadLetter[]> {
  const rows = await query<{ body: string; reason: string | null }>("select body, reason from dead_letters order by id");
  return rows.map(({ body, reason }) => ({ body, reason: reason ?? undefined }));
}

// Scenarios are independent: each starts with nothing waiting on the queue,
// so a message an earlier scenario left cannot arrive in this one - and with
// nothing that message wrote once the database had been emptied.
Before(async function () {
  if (receives.length === 0) return;
  await settled({ timeout: 30_000 });
  await resetDatabase();
});

AfterAll(function () {
  mkdirSync(".local", { recursive: true });
  writeFileSync(".local/messages-delivered.json", JSON.stringify([...delivered].sort(), null, 2) + "\n");
});
