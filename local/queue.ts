// The API's queue of messages and what was put aside from it, from the command line.
//   node local/queue.ts send <message> [file]   - send messages/<message>.json (or a file of your own) to the queue
//   node local/queue.ts peek                    - how many messages have been sent and dealt with (local), or the queue's own state (deployed)
//   node local/queue.ts dead-letters            - the messages that were put aside, and why
//   node local/queue.ts redrive                 - send them to the queue again, to be handled again
// ENV=local (the default) is the stack `task dev` keeps up; ENV=cloudflare is the
// deployed stack called NAME, with your Cloudflare credentials.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { admin, localStack } from "./admin.ts";
import { deployed, push, sql, stackName } from "./cloudflare.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

export type DeadLetter = { id: number; at: string; reason: string | null; attempts: number; body: string };
const DEAD_LETTERS = "select id, at, reason, attempts, body from dead_letters order by id";
/** A dead letter's body as it was sent: JSON as the value it was, anything else as text. */
const sent = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
};

const [command, name, given] = process.argv.slice(2);
const remote = deployed();
const stack = remote ? stackName("queue") : (localStack("queue"), "api-local");
const queue = `${stack}-messages`;

if (command === "send") {
  const file = given ?? `messages/${name}.json`;
  if (!name || !existsSync(file)) fail(`queue:send - ${file} does not exist. Say an example from messages/ by name (task queue:send -- <name>), or a name and a file of your own.`);
  const body = sent(readFileSync(file, "utf8"));
  if (remote) await push(queue, body);
  else await admin("/queues/send", { body });
  console.log(`sent ${file} to ${queue}`);
} else if (command === "peek") {
  if (remote) {
    for (const each of [queue, `${queue}-dlq`]) spawnSync("npx", ["wrangler", "queues", "info", each], { stdio: "inherit", env: { ...process.env, NODE_OPTIONS: "" } });
  } else {
    const { sent: count, dealt_with } = await admin<{ sent: number; dealt_with: number }>("/queues/settled");
    console.log(`${queue}: ${count} sent since the stack started, ${dealt_with} dealt with, ${Math.max(0, count - dealt_with)} waiting or being handled`);
  }
  const [{ count } = { count: 0 }] = remote ? sql<{ count: number }>(stack, "select count(*) as count from dead_letters") : (await admin<{ results: { count: number }[] }>("/d1/query", { sql: "select count(*) as count from dead_letters" })).results;
  console.log(`put aside (task dlq:peek): ${count}`);
} else if (command === "dead-letters") {
  const letters = remote ? sql<DeadLetter>(stack, DEAD_LETTERS) : (await admin<{ results: DeadLetter[] }>("/d1/query", { sql: DEAD_LETTERS })).results;
  if (letters.length === 0) console.log("no message has been put aside");
  for (const letter of letters) console.log(`${letter.at}  ${letter.reason ?? `the queue gave up after offering it ${letter.attempts} times`}\n  ${letter.body}`);
} else if (command === "redrive") {
  if (remote) {
    const letters = sql<DeadLetter>(stack, DEAD_LETTERS);
    for (const letter of letters) {
      await push(queue, sent(letter.body));
      sql(stack, `delete from dead_letters where id = ${Number(letter.id)}`);
    }
    console.log(`sent ${letters.length} messages to ${queue} again`);
  } else {
    const { redriven } = await admin<{ redriven: number }>("/queues/redrive");
    console.log(`sent ${redriven} messages to ${queue} again`);
  }
} else {
  fail("usage: node local/queue.ts send <message> [file] | peek | dead-letters | redrive");
}
