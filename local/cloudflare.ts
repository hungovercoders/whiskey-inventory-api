// A deployed stack, from the command line: what the tasks need of Cloudflare
// itself when ENV=cloudflare. The stack is the one called NAME; the account
// and the token are yours, in CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN
// (docs/deploying.md says what the token must allow).
import { spawnSync } from "node:child_process";

export const deployed = () => (process.env.ENV ?? "local") === "cloudflare";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

/** The stack a task is about, or the task ends saying how to name it. */
export function stackName(task: string): string {
  return process.env.NAME || fail(`${task}: say which stack - NAME=<stack name> ENV=cloudflare task ${task}`);
}

/** Call Cloudflare's API for your account; its result, or the task ends with what it said. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID || fail("set CLOUDFLARE_ACCOUNT_ID to the account the stack is deployed in");
  const token = process.env.CLOUDFLARE_API_TOKEN || fail("set CLOUDFLARE_API_TOKEN to a token that may do this (docs/deploying.md)");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const answer = (await response.json()) as { success?: boolean; errors?: { message: string }[]; result: T };
  if (!response.ok || answer.success === false) fail(`Cloudflare answered ${response.status} to ${path}: ${(answer.errors ?? []).map((error) => error.message).join("; ")}`);
  return answer.result;
}

/** A queue's id, from its name: the API addresses a queue by id. */
export async function queueId(name: string): Promise<string> {
  const queues = await api<{ queue_id: string; queue_name: string }[]>("/queues");
  return queues.find((queue) => queue.queue_name === name)?.queue_id ?? fail(`there is no queue called ${name} in this account - is the stack deployed?`);
}

/** Put a message on a queue, as any sender outside Cloudflare would. */
export async function push(queue: string, body: unknown): Promise<void> {
  await api(`/queues/${await queueId(queue)}/messages`, { method: "POST", body: typeof body === "string" ? { body, content_type: "text" } : { body, content_type: "json" } });
}

/** Rows from the deployed stack's database, through Wrangler. */
export function sql<Row = Record<string, unknown>>(database: string, statement: string): Row[] {
  const run = spawnSync("npx", ["wrangler", "d1", "execute", database, "--remote", "--json", "--command", statement], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } });
  if (run.status !== 0) fail(`could not query ${database}\n${run.stdout}${run.stderr}`);
  return (JSON.parse(run.stdout) as { results: Row[] }[])[0]?.results ?? [];
}
