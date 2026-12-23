// The events the API publishes, from the command line: the outbox, in the
// database, is where each is written, and its record of what was sent.
//   node local/events.ts tail [type]     - follow the events as they are published
//   node local/events.ts outbox          - the events written but not yet on the events queue
//   node local/events.ts unpublished     - the events that were set aside, and why
//   node local/events.ts retry           - publish those again, and whatever is waiting
// ENV=local (the default) is the stack `task dev` keeps up; ENV=cloudflare is the
// deployed stack called NAME, with your Cloudflare credentials.
import { admin, localStack } from "./admin.ts";
import { deployed, sql, stackName } from "./cloudflare.ts";

type Row = { seq: number; id: string; type: string; event: string; written_at: string; published_at: string | null; reason: string | null; attempts: number; last_error: string | null };

const remote = deployed();
const stack = remote ? stackName("events") : (localStack("events"), "api-local");
/** Run SQL on the stack's database. Values are written into the statement, so only ever ones made here. */
const rows = async (statement: string): Promise<Row[]> => (remote ? sql<Row>(stack, statement) : (await admin<{ results: Row[] }>("/d1/query", { sql: statement })).results);

const [command, type] = process.argv.slice(2);
if (command === "tail") {
  if (type && !/^[\w.-]+$/.test(type)) throw new Error(`"${type}" is not an event type`);
  console.log(`following the events ${stack} publishes${type ? ` of type ${type}` : ""} (Ctrl-C to stop)`);
  let after = 0;
  for (;;) {
    for (const row of await rows(`select seq, event from outbox where published_at is not null and seq > ${after}${type ? ` and type = '${type}'` : ""} order by seq`)) {
      console.log(row.event);
      after = Math.max(after, row.seq);
    }
    await new Promise((resolve) => setTimeout(resolve, remote ? 5000 : 1000));
  }
} else if (command === "outbox") {
  const waiting = await rows("select seq, id, type, written_at, attempts, last_error from outbox where published_at is null and set_aside_at is null order by seq");
  if (waiting.length === 0) console.log("nothing is waiting in the outbox: the forwarder is up to date");
  for (const row of waiting) console.log(`${row.written_at}  ${row.type}  ${row.id}${row.attempts > 0 ? `  tried ${row.attempts} times: ${row.last_error}` : ""}`);
} else if (command === "unpublished") {
  const aside = await rows("select seq, id, type, event, set_aside_at as written_at, reason from outbox where set_aside_at is not null order by seq");
  if (aside.length === 0) console.log("no event has been set aside");
  for (const row of aside) console.log(`${row.written_at}  ${row.reason}\n  ${row.event}`);
} else if (command === "retry") {
  await rows("update outbox set set_aside_at = null, reason = null where set_aside_at is not null");
  // Locally the schedule does not run by itself; deployed, the forwarder's next run is within the minute.
  if (!remote) await admin("/scheduled", { cron: "* * * * *" });
  console.log(remote ? "the events that were set aside are waiting again: the forwarder publishes them within a minute" : "published what was waiting; task outbox:list shows anything that could not be");
} else {
  console.error("usage: node local/events.ts tail [type] | outbox | unpublished | retry");
  process.exit(1);
}
