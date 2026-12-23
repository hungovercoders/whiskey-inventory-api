// The events the API publishes, at rest in R2, from the command line.
//   node local/data.ts test          - gate: the data that landed keeps the data contract (schema and quality rules), raw and in Parquet
//   node local/data.ts query [sql]   - run SQL over the data with DuckDB, a view per event already defined; no SQL opens its shell
//   node local/data.ts browse        - the same views in Harlequin
//   node local/data.ts compact       - compact the raw JSON into Parquet now, as the daily schedule does
// ENV=local (the default) is the local stack, whose bucket is in workerd and
// is read through the stack's admin endpoint: its data is the scenarios' own,
// so it is tested and queried from a private copy that is removed when the
// task ends. ENV=cloudflare is the deployed stack's bucket, read where it is
// through R2's S3 API with a token of your own: CLOUDFLARE_ACCOUNT_ID,
// R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (docs/data.md). Each live major of
// the data contract keeps its data under a prefix of its own: `test` tests
// every one; `query` and `browse` read the newest, or the one DATA_MAJOR names.
import { AwsClient } from "aws4fetch";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { parse, parseDocument } from "yaml";
import { contracts } from "../scripts/contracts.ts";
import { layout as layoutOf, locations, texts } from "../scripts/data.ts";
import { parquetSchema, type Property, recentDays } from "../src/lib/compactor.ts";
import { compactStored, type Layout, type Storage } from "../src/lib/data.ts";
import { admin, localStack } from "./admin.ts";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const where = process.env.ENV ?? "local";
const remote = where === "cloudflare";
// A contract that names no server yet - the template's starter - keeps nothing.
const majors = contracts("datacontract").filter((contract) => ((parse(readFileSync(contract.path, "utf8")) as { servers?: unknown[] } | null)?.servers ?? []).length > 0);
// An API that keeps no data has nothing to test; asking to read it is a mistake.
if (majors.length === 0) {
  if (process.argv[2] !== "test") fail("data: no specs/contracts/datacontract.v<N>.yaml names a server, so the events this API publishes are not kept as data");
  console.log("data:test - no specs/contracts/datacontract.v<N>.yaml names a server, so the events this API publishes are not kept as data");
  process.exit(0);
}
// Every major is tested, each in a run of its own.
if (process.argv[2] === "test" && !process.env.DATA_MAJOR && majors.length > 1) {
  for (const { major } of majors) {
    const run = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, DATA_MAJOR: `v${major}` } });
    if (run.status !== 0) process.exit(run.status ?? 1);
  }
  process.exit(0);
}
const chosen = process.env.DATA_MAJOR
  ? (majors.find(({ major }) => `v${major}` === process.env.DATA_MAJOR) ?? fail(`data: DATA_MAJOR is ${process.env.DATA_MAJOR}, which is not a live major (${majors.map(({ major }) => `v${major}`).join(", ")})`))
  : majors.at(-1)!;
const CONTRACT = chosen.path;
const kept = locations(texts(), process.env.DATA_SERVER || "production");
const bucket = kept.bucket ?? fail(`data: ${CONTRACT} names no ${process.env.DATA_SERVER || "production"} server, so this stack keeps no data`);
const { raw: prefix, parquet: parquetPrefix } = kept.majors[`v${chosen.major}`] ?? fail(`data: ${CONTRACT} names no ${process.env.DATA_SERVER || "production"} server, so this stack keeps no data for it`);
const layout: Layout = { majors: kept.majors, objects: layoutOf(texts()) as Layout["objects"] };
// Inside `task acceptance` the stack is the one the scenarios ran against.
const inAcceptance = Boolean(process.env.ADMIN_URL) && !remote;

// --- The bucket ---------------------------------------------------------------

const account = () => process.env.CLOUDFLARE_ACCOUNT_ID || fail("data: set CLOUDFLARE_ACCOUNT_ID to the account the stack is deployed in");
const credentials = () => ({
  accessKeyId: process.env.R2_ACCESS_KEY_ID || fail("data: set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY to an R2 API token that may read the bucket (docs/data.md)"),
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || fail("data: set R2_SECRET_ACCESS_KEY, with R2_ACCESS_KEY_ID"),
});
const endpoint = () => `https://${account()}.r2.cloudflarestorage.com`;

/** The deployed stack's bucket, through R2's S3 API. */
function remoteStore(): Storage & { bytes(key: string): Promise<Uint8Array> } {
  const r2 = new AwsClient({ ...credentials(), service: "s3", region: "auto" });
  const object = (key: string) => `${endpoint()}/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const ok = async (response: Response, what: string) => (response.ok ? response : fail(`data: R2 answered ${response.status} to ${what}: ${(await response.text()).slice(0, 300)}`));
  const bytes = async (key: string) => new Uint8Array(await (await ok(await r2.fetch(object(key)), `reading ${key}`)).arrayBuffer());
  return {
    async list(under) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const url = `${endpoint()}/${bucket}?list-type=2&prefix=${encodeURIComponent(under)}${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
        const xml = await (await ok(await r2.fetch(url), `listing ${under}`)).text();
        keys.push(...[...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1]!.replace(/&amp;/g, "&")));
        token = /<NextContinuationToken>([^<]+)</.exec(xml)?.[1];
      } while (token);
      return keys;
    },
    bytes,
    text: async (key) => new TextDecoder().decode(await bytes(key)),
    async put(key, body, contentType) {
      await ok(await r2.fetch(object(key), { method: "PUT", body, headers: { "content-type": contentType } }), `writing ${key}`);
    },
  };
}

/** The local stack's bucket, through its admin endpoint. */
function localStore(): Storage & { bytes(key: string): Promise<Uint8Array> } {
  const stack = localStack("data");
  const bytes = async (key: string) => Buffer.from((await admin<{ base64: string }>("/r2/get", { key }, stack)).base64, "base64");
  return {
    list: async (under) => (await admin<{ keys: string[] }>("/r2/list", { prefix: under }, stack)).keys,
    bytes,
    text: async (key) => new TextDecoder().decode(await bytes(key)),
    async put(key, body, contentType) {
      await admin("/r2/put", { key, base64: Buffer.from(body).toString("base64"), contentType }, stack);
    },
  };
}
const store = remote ? remoteStore() : localStore();

type SchemaObject = { name: string; physicalName?: string };
const schemas = ((parseDocument(readFileSync(CONTRACT, "utf8")).toJS() as { schema?: SchemaObject[] }).schema ?? []).filter((object) => object.physicalName);
const nameOf = (type: string) => schemas.find((candidate) => candidate.physicalName === type)?.name;

type Stored = { key: string; type: string; day: string };
/** Everything under a prefix that is an event, or a day's Parquet: <prefix>type=<event type>/dt=<day>/<file>. Names only; nothing is read. */
async function stored(under = prefix): Promise<Stored[]> {
  return (await store.list(under)).flatMap((key) => {
    const match = /type=([^/]+)\/dt=([^/]+)\/[^/]+$/.exec(key);
    return match ? [{ key, type: match[1]!, day: match[2]! }] : [];
  });
}

/**
 * A copy of the data on this machine - only ever of the local stack's, which
 * is the scenarios' own, and never kept: a private directory outside the
 * repository, removed when the task ends, however it ends.
 */
function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), "data-")); // readable by this user alone
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(1));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function copyTo(dir: string, objects: Stored[], kind: "raw" | "parquet"): Promise<void> {
  for (const object of objects) {
    const file = join(dir, kind, nameOf(object.type) ?? "_undescribed", `dt=${object.day}`, object.key.split("/").pop()!);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await store.bytes(object.key), { mode: 0o600 });
  }
}

// --- test ---------------------------------------------------------------------

const cliVersion = () => process.env.DATACONTRACT_CLI_VERSION ?? fail("data: DATACONTRACT_CLI_VERSION is not set - run this through `task data:test`");
/** The Data Contract CLI's own test of each contract against the server called `data`. */
function runCli(files: string[]): boolean {
  // R2 through S3's API: the CLI is told the endpoint in each contract, and the token here.
  const env = remote ? { ...process.env, DATACONTRACT_S3_ACCESS_KEY_ID: credentials().accessKeyId, DATACONTRACT_S3_SECRET_ACCESS_KEY: credentials().secretAccessKey, DATACONTRACT_S3_REGION: "auto" } : process.env;
  return files.every((file) => spawnSync("uvx", ["--from", `datacontract-cli[duckdb,s3]==${cliVersion()}`, "datacontract", "test", "--server", "data", file], { stdio: "inherit", env }).status === 0);
}

type Place = { object: SchemaObject; label: string; server: Record<string, string> };
/** One contract for each event and place: the contract as written, pointed at where that event's data is. */
function contractsFor(dir: string, places: Place[], format: Record<string, string>, quality: (properties: { name: string; quality?: unknown[] }[]) => unknown[] = (properties) => properties): string[] {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const contract = parseDocument(readFileSync(CONTRACT, "utf8")).toJS() as { schema: (SchemaObject & { properties?: { name: string; quality?: unknown[] }[] })[] };
  return places.map(({ object, label, server }) => {
    const doc = parseDocument(readFileSync(CONTRACT, "utf8"));
    doc.set("servers", [{ server: "data", ...server, ...format }]);
    const own = contract.schema.find((candidate) => candidate.name === object.name)!;
    // The CLI names the table it reads after physicalName; the place is already said.
    doc.set("schema", [{ ...own, physicalName: object.name, properties: quality(own.properties ?? []) }]);
    const file = join(dir, `${label}.yaml`);
    writeFileSync(file, doc.toString({ lineWidth: 0 }));
    return file;
  });
}

async function test(): Promise<void> {
  const given = process.env.DATA_DAYS ?? "2";
  if (remote && !/^[1-9]\d*$/.test(given)) fail(`data:test - DATA_DAYS is how many recent days of the deployed stack's data to test, a whole number from 1; it is "${given}"`);
  const days = remote ? Number(given) : undefined;
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) : "";
  const recent = async () => (await stored()).filter((object) => object.day >= since);

  // What the scenarios published (steps/events.ts): the data is complete when each of them has landed.
  // An event is kept under its id, so which have landed is read from the names alone.
  const expected: string[] = inAcceptance && existsSync(".local/event-ids-published.json") ? JSON.parse(readFileSync(".local/event-ids-published.json", "utf8")) : [];
  const idOf = (object: Stored) => decodeURIComponent(object.key.split("/").pop()!.replace(/\.json$/, ""));
  let objects = await recent();
  for (const deadline = Date.now() + 60_000; expected.length > 0; ) {
    const ids = new Set(objects.map(idOf));
    if (expected.every((id) => ids.has(id)) || Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 1_000));
    objects = await recent();
  }
  const ids = new Set(objects.map(idOf));
  const at = `s3://${bucket}/${prefix}`;

  const problems: string[] = [];
  const missing = expected.filter((id) => !ids.has(id));
  if (missing.length > 0) problems.push(`${missing.length} of the ${expected.length} events the scenarios published never landed in ${at} (the first: ${missing[0]})`);
  const undescribed = [...new Set(objects.filter((object) => !nameOf(object.type)).map((object) => object.type))];
  if (undescribed.length > 0) problems.push(`events landed of a type the data contract does not describe: ${undescribed.join(", ")}`);
  const withData = schemas.filter((object) => objects.some((landed) => landed.type === object.physicalName));
  const without = schemas.filter((object) => !withData.includes(object));
  // The scenarios publish every event (publish:check), so after them none may be missing. Any other time a quiet event is not a fault.
  if (inAcceptance && expected.length > 0) problems.push(...without.map((object) => `no ${object.name} event landed, so its part of the contract was not tested`));
  if (problems.length > 0) fail(["data:test failed", ...problems.map((problem) => `  - ${problem}`)].join("\n"));
  if (withData.length === 0) return console.log(`data:test - nothing has landed in ${at}${days ? ` in the last ${days} days` : ""}, so there is nothing to test`);

  // The local stack's data is read from a private copy; a deployed stack's where it is, a day at a time.
  const copy = remote ? undefined : temporary();
  if (copy) await copyTo(copy, objects, "raw");
  const places = withData.flatMap((object): Place[] => {
    if (copy) return [{ object, label: object.name, server: { type: "local", path: `${copy}/raw/${object.name}/*/*.json` } }];
    const landed = [...new Set(objects.filter((candidate) => candidate.type === object.physicalName).map((candidate) => candidate.day))].sort();
    return landed.map((day) => ({ object, label: `${object.name}.${day}`, server: { type: "s3", location: `s3://${bucket}/${prefix}type=${object.physicalName}/dt=${day}/*`, endpointUrl: endpoint() } }));
  });
  const files = contractsFor(resolve(".local", "datacontract.test"), places, { format: "json", delimiter: "new_line" });
  if (!runCli(files)) fail(`data:test failed - the data in ${at} does not keep ${CONTRACT} (above)`);
  console.log(`data:test ok - the data in ${at} keeps the data contract: ${withData.length} events' data${without.length > 0 ? `; none landed of ${without.map((object) => object.name).join(", ")}` : ""}`);
  await testParquet(expected, days, copy);
}

/** Run the compaction now, as its schedule does: the same code, on this stack's bucket. */
async function compactNow() {
  return compactStored(store, layout, { lookbackDays: Number(process.env.DATA_DAYS ?? 3) });
}

/**
 * The Parquet keeps the contract too. In acceptance the compaction is run
 * first, and every event the scenarios published must be in it exactly once;
 * deployed, the last DATA_DAYS whole days are tested, which the schedule has compacted.
 */
async function testParquet(expected: string[], days: number | undefined, copy: string | undefined): Promise<void> {
  if (inAcceptance) await admin("/scheduled", { cron: "17 0 * * *" });
  const today = new Date().toISOString().slice(0, 10);
  const since = days ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) : "";
  const files = (await stored(parquetPrefix)).filter((file) => file.day >= since && (!days || file.day < today));
  const at = `s3://${bucket}/${parquetPrefix}`;
  const problems: string[] = [];
  const buffer = async (key: string) => {
    const body = await store.bytes(key);
    return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
  };
  if (inAcceptance && expected.length > 0) {
    const seen = new Map<string, number>();
    for (const file of files) for (const row of (await parquetReadObjects({ file: await buffer(file.key), columns: ["id"] })) as { id: string }[]) seen.set(row.id, (seen.get(row.id) ?? 0) + 1);
    const missing = expected.filter((id) => !seen.has(id));
    const repeated = [...seen].filter(([, count]) => count > 1).map(([id]) => id);
    if (missing.length > 0) problems.push(`${missing.length} of the ${expected.length} events the scenarios published are not in the Parquet in ${at} (the first: ${missing[0]})`);
    if (repeated.length > 0) problems.push(`${repeated.length} events are in the Parquet more than once (the first: ${repeated[0]}): each should be there once`);
  }
  // The CLI cannot check a Parquet column's type yet: every file's schema is held to the one the contract gives.
  const typed = parseDocument(readFileSync(CONTRACT, "utf8")).toJS() as { schema?: { physicalName?: string; properties?: Property[] }[] };
  const columns = (elements: { name: string; type?: unknown; converted_type?: unknown; repetition_type?: unknown; num_children?: unknown }[]) =>
    elements.map(({ name, type, converted_type, repetition_type, num_children }) => JSON.stringify([name, type ?? null, converted_type ?? null, repetition_type ?? null, num_children ?? null]));
  for (const file of files) {
    const object = typed.schema?.find((candidate) => candidate.physicalName === file.type);
    if (!object) continue;
    const written = parquetMetadata(await buffer(file.key)).schema.slice(1);
    const [have, want] = [columns(written as never[]), columns(parquetSchema(object.properties ?? []).slice(1) as never[])];
    if (have.join() !== want.join()) problems.push(`${file.key} is not typed as the contract says: columns ${have.filter((c) => !want.includes(c)).join(", ") || "(in another order)"} where it says ${want.filter((c) => !have.includes(c)).join(", ")}`);
  }
  const compacted = schemas.filter((object) => files.some((file) => file.type === object.physicalName));
  if (problems.length > 0) fail(["data:test failed", ...problems.map((problem) => `  - ${problem}`)].join("\n"));
  if (compacted.length === 0) return console.log(`data:test - nothing has been compacted into ${at}${days ? ` in the last ${days} whole days` : ""}, so there is no Parquet to test`);

  // One contract for each event type and place, as for the raw JSON, read as Parquet; and an id is there once.
  if (copy) await copyTo(copy, files, "parquet");
  const places = compacted.flatMap((object): Place[] => {
    if (copy) return [{ object, label: object.name, server: { type: "local", path: `${copy}/parquet/${object.name}/*/*.parquet` } }];
    const landed = [...new Set(files.filter((file) => file.type === object.physicalName).map((file) => file.day))].sort();
    return landed.map((day) => ({ object, label: `${object.name}.${day}`, server: { type: "s3", location: `s3://${bucket}/${parquetPrefix}type=${object.physicalName}/dt=${day}/*.parquet`, endpointUrl: endpoint() } }));
  });
  const once = (properties: { name: string; quality?: unknown[] }[]) => properties.map((property) => (property.name === "id" ? { ...property, quality: [...(property.quality ?? []), { metric: "duplicateValues", mustBe: 0 }] } : property));
  if (!runCli(contractsFor(resolve(".local", "datacontract.test-parquet"), places, { format: "parquet" }, once))) fail(`data:test failed - the Parquet in ${at} does not keep ${CONTRACT} (above)`);
  console.log(`data:test ok - the Parquet in ${at} keeps the data contract, each event once: ${compacted.length} events' data`);
}

// --- query, browse ------------------------------------------------------------

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** A DuckDB script that defines a view for every event that has data. Returns its path. */
async function views(): Promise<string> {
  const lines: string[] = [];
  // The raw JSON is kept for years, so its views read only the last DATA_RAW_DAYS days (2): what the
  // daily compaction has not reached yet. Everything older is in the Parquet views.
  const given = process.env.DATA_RAW_DAYS ?? "2";
  if (!/^[1-9]\d*$/.test(given)) fail(`data: DATA_RAW_DAYS is how many recent days of raw JSON the <event>_raw views read, a whole number from 1; it is "${given}"`);
  const rawDays = recentDays(new Date(), Number(given));
  const objects = (await stored()).filter((object) => rawDays.includes(object.day));
  const parquetFiles = await stored(parquetPrefix);
  let source: (object: SchemaObject) => string;
  let parquetSource: (object: SchemaObject) => string;
  if (remote) {
    // Reading R2 needs DuckDB's httpfs extension, which it downloads the first time.
    if (duckdb(["-c", "INSTALL httpfs; LOAD httpfs;"]).status !== 0) fail("data: DuckDB could not install its httpfs extension here, which is what reads R2: run this where DuckDB can reach extensions.duckdb.org");
    lines.push("LOAD httpfs;", `CREATE OR REPLACE SECRET data (TYPE r2, KEY_ID ${quote(credentials().accessKeyId)}, SECRET ${quote(credentials().secretAccessKey)}, ACCOUNT_ID ${quote(account())});`);
    // Only the days that have data, each by its partition: a glob over every day would list years of files.
    const daysOf = (object: SchemaObject) => [...new Set(objects.filter((each) => each.type === object.physicalName).map((each) => each.day))].sort();
    source = (object) => `read_json([${daysOf(object).map((day) => quote(`r2://${bucket}/${prefix}type=${object.physicalName}/dt=${day}/*`)).join(", ")}], format='newline_delimited', hive_partitioning=true, union_by_name=true)`;
    parquetSource = (object) => `read_parquet(${quote(`r2://${bucket}/${parquetPrefix}type=${object.physicalName}/*/*.parquet`)}, hive_partitioning=true)`;
  } else {
    const copy = temporary();
    await copyTo(copy, objects, "raw");
    await copyTo(copy, parquetFiles, "parquet");
    source = (object) => `read_json(${quote(`${copy}/raw/${object.name}/*/*.json`)}, format='newline_delimited', hive_partitioning=true, union_by_name=true)`;
    parquetSource = (object) => `read_parquet(${quote(`${copy}/parquet/${object.name}/*/*.parquet`)}, hive_partitioning=true)`;
  }
  const defined: string[] = [];
  for (const object of schemas.filter((each) => objects.some((landed) => landed.type === each.physicalName))) {
    // An event is delivered at least once, so it can be stored twice: a view shows each once.
    lines.push(`CREATE OR REPLACE VIEW ${object.name}_raw AS SELECT * REPLACE (CAST("time" AS TIMESTAMPTZ) AS "time") FROM ${source(object)} QUALIFY row_number() OVER (PARTITION BY id ORDER BY "time") = 1;`);
    defined.push(`${object.name}_raw`);
  }
  // The days compacted to Parquet: typed by the contract, each event once already.
  for (const object of schemas.filter((each) => parquetFiles.some((file) => file.type === each.physicalName))) {
    lines.push(`CREATE OR REPLACE VIEW ${object.name} AS SELECT * FROM ${parquetSource(object)};`);
    defined.push(object.name);
  }
  console.error(`data: ${defined.length > 0 ? `views ${defined.join(", ")}` : "no views - nothing has landed yet"} over s3://${bucket}/${prefix} (<event>_raw: the last ${given} days, DATA_RAW_DAYS widens it) and s3://${bucket}/${parquetPrefix} (<event>: every day compacted)`);
  const file = resolve(".local", `data-${where}.sql`);
  mkdirSync(dirname(file), { recursive: true });
  // It may hold the token the views read with: readable by nobody else, and gone when the task ends, however it ends.
  rmSync(file, { force: true });
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) if (process.listenerCount(signal) === 0) process.on(signal, () => {});
  process.on("exit", () => rmSync(file, { force: true }));
  return file;
}

// DuckDB's own command line, and the DuckDB inside Harlequin, at the one version the Taskfile pins: they share extensions.
const duckdbVersion = () => process.env.DUCKDB_VERSION ?? fail("data: DUCKDB_VERSION is not set - run this through its task");
function duckdb(args: string[], inherit = false) {
  return spawnSync("uvx", ["--from", `duckdb-cli==${duckdbVersion()}`, "duckdb", ...args], inherit ? { stdio: "inherit" } : { encoding: "utf8" });
}

const [command, ...rest] = process.argv.slice(2);
if (command === "test") await test();
else if (command === "compact") {
  const done = await compactNow();
  console.log(`data:compact - ${done.written.length} files, ${done.written.reduce((sum, file) => sum + file.events, 0)} events, over ${done.days.join(", ")}${done.rejected.length > 0 ? `; ${done.rejected.length} events could not be placed: ${JSON.stringify(done.rejected.slice(0, 3))}` : ""}`);
} else if (command === "query") {
  const init = await views();
  const sql = rest.join(" ").trim();
  const run = duckdb(["-init", init, ...(sql ? ["-c", sql] : [])], true);
  rmSync(init, { force: true });
  process.exit(run.status ?? 1);
} else if (command === "browse") {
  const version = process.env.HARLEQUIN_VERSION ?? fail("data: HARLEQUIN_VERSION is not set - run this through `task data:browse`");
  const init = await views();
  const run = spawnSync("uvx", ["--with", `duckdb==${duckdbVersion()}`, `harlequin==${version}`, "--init-path", init], { stdio: "inherit" });
  rmSync(init, { force: true });
  process.exit(run.status ?? 1);
} else fail("data: test | query [sql] | browse | compact");
