#!/usr/bin/env node
// Bring up the local stack and either keep it running or run a command against it:
//   1. the built Worker (dist/, from `task build`) in workerd, the Workers runtime,
//      with every binding its Wrangler config names: the database, and whatever
//      a component adds - through Wrangler's own test harness, so the stack is
//      made from the config that deploys (src/generated/wrangler.json)
//   2. migrations/ applied to its database
//   3. a local admin endpoint, for the tasks and the scenarios that need to
//      reach behind the API: empty the database, query it, read the Worker's logs
//   node local/stack.mjs                      keep running (task dev)
//   node local/stack.mjs -- npx cucumber-js   run the command with BASE_URL set, then stop
// Every run starts a stack of its own, empty, on ports of its own: `task dev`
// and `task ci` can run side by side. Nothing here needs a Cloudflare account.
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createTestHarness } from "wrangler";

const args = process.argv.slice(2);
const sep = args.indexOf("--");
const command = sep === -1 ? [] : args.slice(sep + 1);

const CONFIG = join("src", "generated", "wrangler.json");
// Written while `task dev` is up, for `task http` and the tasks that talk to the stack.
const stackFile = join(".local", "stack.json");
// The callers the local stack accepts: tokens signed by a key made here, once
// (local/token.ts signs them). The Worker verifies them as it would a real
// issuer's, against the public half.
const keyFile = join(".local", "jwt.json");

let server;
let admin;
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (command.length === 0) rmSync(stackFile, { force: true });
  admin?.close();
  await server?.close().catch(() => {});
  process.exit(code);
}
process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));

function signingKey() {
  if (!existsSync(keyFile)) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwks = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "local", alg: "RS256", use: "sig" }] };
    writeFileSync(keyFile, JSON.stringify({ issuer: "https://issuer.invalid/", audience: "local", private_key: privateKey.export({ format: "jwk" }), jwks }, null, 2) + "\n", { mode: 0o600 });
  }
  return JSON.parse(readFileSync(keyFile, "utf8"));
}

/** Every table of the API's own: not SQLite's, not D1's record of migrations. */
const TABLES = "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' and name != 'd1_migrations' order by name";

/** What the admin endpoint can do, by path. Each takes the request's JSON body and the Worker's bindings. */
const actions = {
  // Run one SQL statement on the database: { sql, params } -> { results, meta }.
  "/d1/query": async ({ sql, params = [] }, env) => {
    const { results, meta } = await env.DB.prepare(sql).bind(...params).all();
    return { results, meta };
  },
  // Empty every table, so a scenario starts from nothing. The schema stays.
  "/d1/reset": async (_, env) => {
    const { results } = await env.DB.prepare(TABLES).all();
    if (results.length > 0) await env.DB.batch([env.DB.prepare("pragma defer_foreign_keys = on"), ...results.map(({ name }) => env.DB.prepare(`delete from "${name}"`))]);
    return { tables: results.map(({ name }) => name) };
  },
  // Run what the schedule runs, now: { cron }, one of the Worker's triggers. Nothing fires by itself locally.
  "/scheduled": async ({ cron }) => ({ result: await worker.scheduled({ cron }) }),
  // What the Worker has logged since the stack started.
  "/logs": async () => ({ logs: server.getLogs() }),
  // component:data:start
  // The bucket the events are kept in: its keys under a prefix, one object, and writing one.
  "/r2/list": async ({ prefix = "" }, env) => {
    const keys = [];
    let cursor;
    do {
      const page = await env.DATA.list({ prefix, cursor });
      keys.push(...page.objects.map((object) => object.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return { keys };
  },
  "/r2/get": async ({ key }, env) => {
    const object = await env.DATA.get(key);
    if (!object) throw Object.assign(new Error(`no such object: ${key}`), { status: 404 });
    return { base64: Buffer.from(await object.arrayBuffer()).toString("base64") };
  },
  "/r2/put": async ({ key, base64, contentType }, env) => {
    await env.DATA.put(key, Buffer.from(base64, "base64"), { httpMetadata: { contentType } });
    return {};
  },
  // component:data:end
  // component:consume:start
  // Put a message on the API's queue, as a sender would: { body }, a value sent as JSON or a string sent as text.
  "/queues/send": async ({ body }, env) => {
    await send(env, body);
    return {};
  },
  // How many messages were sent, and how many the consumer has finished with:
  // each message is logged once when it is handled, a duplicate, or put aside.
  "/queues/settled": async () => ({ sent, dealt_with: outcomes(["handled", "duplicate", "dead_lettered"]) }),
  // Send every message that was put aside to the queue again.
  "/queues/redrive": async (_, env) => {
    const { results } = await env.DB.prepare("select id, body from dead_letters order by id").all();
    for (const { id, body } of results) {
      let value = body;
      try {
        value = JSON.parse(body);
      } catch {}
      await send(env, value);
      await env.DB.prepare("delete from dead_letters where id = ?").bind(id).run();
    }
    return { redriven: results.length };
  },
  // component:consume:end
};

/** The lines of the Worker's log that are a record of its own (src/lib/log.ts), read. */
function records() {
  return server.getLogs().flatMap(({ message }) => {
    try {
      return message.startsWith("{") ? [JSON.parse(message)] : [];
    } catch {
      return [];
    }
  });
}
// component:consume:start
let sent = 0;
async function send(env, body) {
  await env.MESSAGES.send(body, { contentType: typeof body === "string" ? "text" : "json" });
  sent++;
}
const outcomes = (final) => records().filter((line) => line.Body === "message" && final.includes(line.Attributes?.outcome)).length;
// component:consume:end

/** Serve the actions on a port of this run's own, to this machine only. */
function serveAdmin(env) {
  admin = createServer(async (request, response) => {
    const action = actions[new URL(request.url, "http://admin").pathname];
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let status = 200;
    let body;
    try {
      if (!action) throw Object.assign(new Error(`no such action: ${request.url}`), { status: 404 });
      body = await action(chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") : {}, env, worker);
    } catch (error) {
      status = error.status ?? 500;
      body = { error: error.message };
    }
    // One request to a connection: a caller that waits between calls must not find the one it kept has gone.
    response.writeHead(status, { "content-type": "application/json", connection: "close" }).end(JSON.stringify(body));
  });
  return new Promise((resolve) => admin.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${admin.address().port}`)));
}

// When the command failed, what the Worker logged is the first thing to read.
function workerLogs() {
  const lines = server.getLogs().map((entry) => entry.message);
  if (lines.length === 0) return;
  // Errors first: in a long run they are far above the end of the log.
  const errors = lines.filter((line) => /"SeverityText":"ERROR"|\bUncaught\b|\bError:/.test(line));
  if (errors.length > 0) console.error(["", `--- the Worker logged ${errors.length} errors; the last 10 ---`, ...errors.slice(-10).map((line) => line.slice(0, 2000))].join("\n"));
  console.error(["", "--- the end of the Worker's log ---", ...lines.slice(-30).map((line) => line.slice(0, 2000))].join("\n"));
}

mkdirSync(".local", { recursive: true });
if (!existsSync(join("dist", "worker.js")) || !existsSync(CONFIG)) {
  console.error("dist/worker.js is missing - run `task build` first (the tasks that use the stack do)");
  process.exit(1);
}

// Whose the stack is: the owner's to say (owner.json), here as when it is deployed.
const owner = spawnSync(process.execPath, ["--import", "tsx", "scripts/owner.ts", "vars", "api-local", "--local"], { encoding: "utf8" });
if (owner.status !== 0) {
  console.error(owner.stderr.trim() || "could not read owner.json");
  process.exit(1);
}

const key = signingKey();
// What this stack is given that a deployed one is not: who may sign in, and
// anything set in the shell under the name of a var the config has.
const config = JSON.parse(readFileSync(CONFIG, "utf8"));
const fromShell = Object.fromEntries(Object.keys(config.vars ?? {}).filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
const vars = { ...fromShell, ...JSON.parse(owner.stdout), JWT_ISSUER: key.issuer, JWT_AUDIENCE: key.audience, JWT_JWKS: JSON.stringify(key.jwks) };

let worker;
let baseUrl;
let adminUrl;
try {
  server = createTestHarness({ workers: [{ configPath: CONFIG, prebuiltWorkerDir: "dist", vars }] });
  baseUrl = String((await server.listen()).url).replace(/\/$/, "");
  worker = server.getWorker();
  await worker.applyD1Migrations("DB");
  adminUrl = await serveAdmin(await worker.getEnv());
} catch (error) {
  console.error(`the local stack did not start: ${error.message}`);
  await stop(1);
}
console.log(`API ready on ${baseUrl}`);

const env = { ...process.env, BASE_URL: baseUrl, ADMIN_URL: adminUrl, LOCAL_JWT_KEY: keyFile };

if (command.length > 0) {
  const run = spawn(command[0], command.slice(1), { stdio: "inherit", env });
  run.on("error", (error) => {
    console.error(`could not run ${command[0]}: ${error.message}`);
    stop(1);
  });
  run.on("exit", (code, signal) => {
    const status = code ?? (signal ? 1 : 0);
    if (status !== 0) workerLogs();
    stop(status);
  });
} else {
  // task dev: stay up, and tell `task http` (and you) how to call the API.
  const { tokenFor } = await import("./token.mjs");
  writeFileSync(stackFile, JSON.stringify({ base_url: baseUrl, admin_url: adminUrl, token: tokenFor("explorer", key) }, null, 2) + "\n");
  console.log(
    [
      "",
      "The stack stays up until you stop it (Ctrl-C). In another terminal:",
      "  task http                       send the requests in http/contract.http to it",
      `  curl ${baseUrl}/<path>`,
      "  a signed-in caller:             -H \"Authorization: Bearer $(node local/token.mjs <name>)\"",
      "  task db:query -- \"<sql>\"        query its database",
      "  task logs                       what the Worker has logged",
    ].join("\n"),
  );
}
