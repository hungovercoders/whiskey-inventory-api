// Put a stack on Cloudflare, or take it off: the Worker and everything its
// Wrangler config binds it to. A stack is the config (scripts/wrangler-config.ts)
// written for its name, so this only does what Wrangler leaves to you first:
//   - what the Worker is bound to exists before it is deployed: the database,
//     the stack's own queues, the bucket the data contract names
//   - the bucket forgets data when the data contract says it may
//   - migrations/ is applied to the database before the Worker that needs it
//   node scripts/deploy.ts deploy <name> [--dry-run]    - say what would be run, and run nothing
//   node scripts/deploy.ts destroy <name> [--dry-run]
// With your Cloudflare credentials: `wrangler login`, or CLOUDFLARE_API_TOKEN
// and CLOUDFLARE_ACCOUNT_ID. Deployment settings are the vars the skeleton's
// wrangler.jsonc has, given in the environment under their own names
// (JWT_ISSUER, CORS_ALLOWED_ORIGINS, ...); DATA_SERVER says which of the data
// contract's servers this stack is (production).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownerVars, repo } from "./owner.ts";
import { write, type WranglerConfig } from "./wrangler-config.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [action, name, ...flags] = process.argv.slice(2);
const dryRun = flags.includes("--dry-run");
if (!["deploy", "destroy"].includes(action ?? "") || !name) fail("usage: node scripts/deploy.ts deploy|destroy <name> [--dry-run]");
if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name!)) fail(`"${name}" cannot name a Worker: lower case letters, digits and hyphens, at most 63, starting and ending with a letter or digit`);

const env = { ...process.env, NODE_OPTIONS: "", WRANGLER_SEND_METRICS: "false" };
/** Run wrangler; what it printed and whether it succeeded. Nothing that changes the account runs in a dry run. */
function wrangler(args: string[], options: { changes?: boolean; show?: boolean } = {}): { ok: boolean; out: string } {
  const changes = options.changes ?? true;
  const show = options.show ?? changes;
  if (changes && dryRun) {
    console.log(`  would run: wrangler ${args.join(" ")}`);
    return { ok: true, out: "" };
  }
  if (show) console.log(`  wrangler ${args.join(" ")}`);
  const run = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8", env, stdio: ["inherit", "pipe", "pipe"] });
  const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  if (show) process.stdout.write(out);
  return { ok: run.status === 0, out };
}
const must = (args: string[], what: string) => {
  if (!wrangler(args).ok) fail(`deploy: could not ${what}`);
};

// The config for this stack. It says whose the stack is, and is not written until the owner has said.
let owner: Record<string, string>;
try {
  owner = ownerVars(name!, repo());
} catch (error) {
  owner = fail((error as Error).message);
}
const target = join(".local", "deploy", name!, "wrangler.json");
const config = JSON.parse(readFileSync(write(name, target, { ...process.env, ...owner }), "utf8")) as WranglerConfig;
const queues = [...new Set([...(config.queues?.producers ?? []), ...(config.queues?.consumers ?? [])].flatMap((queue) => [queue.queue, queue.dead_letter_queue]).filter((queue): queue is string => typeof queue === "string"))];
const own = (queue: string) => queue.startsWith(`${name}-`);
const bucket = (config.r2_buckets as { bucket_name: string }[] | undefined)?.[0]?.bucket_name;
const database = config.d1_databases[0]!.database_name;

/** The database's id, if the account has one of that name. */
function databaseId(): string | undefined {
  const listed = wrangler(["d1", "list", "--json"], { changes: false });
  if (!listed.ok) fail(`deploy: could not list the account's databases - are you signed in (wrangler login, or CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID)?\n${listed.out}`);
  const found = (JSON.parse(listed.out.slice(listed.out.indexOf("["))) as { name: string; uuid: string }[]).find((each) => each.name === database);
  return found?.uuid;
}

/** The operations the contract secures: a deployed stack that has any must be told whose tokens to accept. */
function secured(): string[] {
  if (!existsSync("src/generated/openapi.json")) return [];
  const contract = JSON.parse(readFileSync("src/generated/openapi.json", "utf8")) as { paths?: Record<string, Record<string, { operationId?: string; security?: Record<string, unknown>[] }>> };
  return Object.values(contract.paths ?? {})
    .flatMap((item) => Object.values(item))
    .filter((operation) => (operation.security ?? []).length > 0 && operation.security!.every((requirement) => Object.keys(requirement).length > 0))
    .map((operation) => operation.operationId ?? "?");
}

if (action === "deploy") {
  if (secured().length > 0 && !config.vars.JWT_ISSUER) {
    fail(`deploy: the contract secures ${secured().join(", ")}, but no token issuer is configured: every call to them would be refused. Set JWT_ISSUER (and JWT_AUDIENCE) - docs/deploying.md#authentication.`);
  }
  console.log(`${dryRun ? "What deploying" : "Deploying"} ${name} ${dryRun ? "would do" : "to Cloudflare"} (${target}):`);
  let id = dryRun ? "<the database's id>" : databaseId();
  if (!id) {
    must(["d1", "create", database], `create the database ${database}`);
    id = databaseId() ?? fail(`deploy: created the database ${database} but could not find it`);
  } else if (dryRun) console.log(`  would create the database ${database} unless the account has it`);
  config.d1_databases[0]!.database_id = id;
  writeFileSync(target, JSON.stringify(config, null, 2) + "\n");

  for (const queue of queues) {
    if (dryRun) {
      console.log(own(queue) ? `  would create the queue ${queue} unless the account has it` : `  would check that the subscriber's queue ${queue} exists`);
    } else if (!wrangler(["queues", "info", queue], { changes: false }).ok) {
      // A subscriber's queue is its owner's to make: sending to one that is not there would lose every event.
      if (!own(queue)) fail(`deploy: subscribers.json names the queue ${queue}, which is not in this account. Its owner creates it; then deploy again.`);
      must(["queues", "create", queue], `create the queue ${queue}`);
    }
  }

  if (bucket) {
    if (dryRun) console.log(`  would create the bucket ${bucket} unless the account has it`);
    else if (!wrangler(["r2", "bucket", "info", bucket], { changes: false }).ok) must(["r2", "bucket", "create", bucket], `create the bucket ${bucket}`);
    // How long each major's data is kept is the data contract's to say: the bucket forgets it then.
    const locations = existsSync("src/generated/data-locations.json") ? (JSON.parse(readFileSync("src/generated/data-locations.json", "utf8")) as { majors: Record<string, { raw: string; parquet: string; raw_days: number; parquet_days: number }> }).majors : {};
    const rules = dryRun ? "" : wrangler(["r2", "bucket", "lifecycle", "list", bucket], { changes: false }).out;
    for (const [major, kept] of Object.entries(locations)) {
      for (const [kind, prefix, days] of [["raw", kept.raw, kept.raw_days], ["parquet", kept.parquet, kept.parquet_days]] as const) {
        const rule = `${major}-${kind}-kept-${days}-days`;
        if (!rules.includes(rule)) must(["r2", "bucket", "lifecycle", "add", bucket, rule, prefix, "--expire-days", String(days), "--force"], `set how long ${prefix} is kept`);
      }
    }
  }

  must(["d1", "migrations", "apply", database, "--remote", "--config", target], "apply migrations/ to the database");
  must(["deploy", "--config", target, "--message", `${owner.REPO}${process.env.GITHUB_SHA ? `@${process.env.GITHUB_SHA.slice(0, 12)}` : ""}`], "deploy the Worker");
  if (!dryRun) console.log(`\n${name} is deployed. task resources NAME=${name} ENV=cloudflare lists what it is made of.`);
} else {
  console.log(`${dryRun ? "What removing" : "Removing"} ${name} ${dryRun ? "would do" : "from Cloudflare"}:`);
  must(["delete", "--name", name!, "--config", target, "--force"], "delete the Worker");
  for (const queue of queues.filter(own)) wrangler(["queues", "delete", queue]);
  wrangler(["d1", "delete", database, "--skip-confirmation"]);
  // What it kept as data outlives it: a bucket is only ever removed by hand.
  if (bucket) console.log(`  The bucket ${bucket} is left as it is: the events it keeps are data, and are not removed with the stack.`);
}
