// The database behind the API: D1. Its tables are made by migrations/, applied
// when the stack starts (local/stack.mjs) or is deployed; this empties it,
// between scenarios and before the fuzz run, and queries it for you.
//   node local/db.ts reset                 empty every table of the local stack
//   node local/db.ts query "<sql>"         run SQL (ENV=local|cloudflare, default local)
import { spawnSync } from "node:child_process";
import { admin, localStack } from "./admin.ts";

/** Empty the local database so every scenario starts from nothing. Only ever the local stack's: there is no way to point this at a deployed one. */
export async function resetDatabase(): Promise<void> {
  await admin("/d1/reset");
}

/** Rows from the local stack's database. */
export async function query<Row = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<Row[]> {
  return (await admin<{ results: Row[] }>("/d1/query", { sql, params })).results;
}

if (process.argv[1]?.endsWith("db.ts")) {
  const [action, sql] = process.argv.slice(2);
  if (action === "reset") {
    await resetDatabase();
  } else if (action === "query" && sql) {
    if ((process.env.ENV ?? "local") === "cloudflare") {
      // The deployed stack's, through Wrangler and your Cloudflare credentials.
      const name = process.env.NAME;
      if (!name) {
        console.error("db:query: say which stack - NAME=<stack name> ENV=cloudflare task db:query -- \"<sql>\"");
        process.exit(1);
      }
      const run = spawnSync("npx", ["wrangler", "d1", "execute", name, "--remote", "--command", sql], { stdio: "inherit", env: { ...process.env, NODE_OPTIONS: "" } });
      process.exit(run.status ?? 1);
    }
    localStack("db:query");
    console.table(await query(sql));
  } else {
    console.error('usage: node local/db.ts reset | query "<sql>"');
    process.exit(1);
  }
}
