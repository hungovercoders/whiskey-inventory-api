// The stack a command-line task or a scenario talks to, behind the API: the
// local one's admin endpoint (local/stack.mjs), which reaches the Worker's own
// bindings. From a scenario it is ADMIN_URL; from another terminal it is the
// one `task dev` wrote to .local/stack.json.
import { existsSync, readFileSync } from "node:fs";

export type Stack = { base_url: string; admin_url: string; token?: string };

/** The running local stack, or the task ends saying how to start one. */
export function localStack(task: string): Stack {
  if (process.env.ADMIN_URL && process.env.BASE_URL) return { base_url: process.env.BASE_URL, admin_url: process.env.ADMIN_URL };
  if (!existsSync(".local/stack.json")) {
    console.error(`${task}: the local stack is not up. Run \`task dev\` in another terminal, or use ENV=cloudflare for the deployed stack.`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(".local/stack.json", "utf8")) as Stack;
}

/** Ask the local stack's admin endpoint to do something; its answer, or its error thrown. */
export async function admin<T = Record<string, unknown>>(action: string, body: unknown = {}, stack: Pick<Stack, "admin_url"> = localStack("admin")): Promise<T> {
  const url = new URL(action, stack.admin_url);
  // Only ever this machine's stack: what these actions do must never reach a deployed one.
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error(`refusing to call ${url.origin}: the admin endpoint is the local stack's, on this machine`);
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `${action} answered ${response.status}`);
  return answer;
}
