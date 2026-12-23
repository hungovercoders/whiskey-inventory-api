// What the Worker has logged. Locally, from the stack `task dev` has up;
// deployed, Wrangler follows the Worker's log as it is written.
//   node local/logs.ts        (ENV=local|cloudflare, NAME=<stack name> for a deployed one)
import { spawnSync } from "node:child_process";
import { admin, localStack } from "./admin.ts";

if ((process.env.ENV ?? "local") === "cloudflare") {
  if (!process.env.NAME) {
    console.error("logs: say which stack - NAME=<stack name> ENV=cloudflare task logs");
    process.exit(1);
  }
  const run = spawnSync("npx", ["wrangler", "tail", process.env.NAME, "--format", "json"], { stdio: "inherit", env: { ...process.env, NODE_OPTIONS: "" } });
  process.exit(run.status ?? 1);
}
const { logs } = await admin<{ logs: { message: string }[] }>("/logs", {}, localStack("logs"));
for (const entry of logs) console.log(entry.message);
