// Glue for specs/features: each sentence drives the API over HTTP only.
// ApiWorld.call holds every response to the contract, so these steps assert
// behaviour and leave shape to the OpenAPI document.
import { Before, type DataTable, Given, Then, When } from "@cucumber/cucumber";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ApiWorld, Json } from "./world.ts";

const WHISKEYS = "/v0/whiskeys";
const DETAILS = ["name", "distillery", "country", "type", "age", "abv"] as const;

/** A table's row as the contract words it: "single malt" is single_malt, an age of "none" is no age statement. */
function detailsOf(row: Record<string, string>): Json {
  const details: Json = {};
  for (const [column, value] of Object.entries(row)) {
    if (column === "type") details.type = value.replaceAll(" ", "_");
    else if (column === "age") details.age = value === "none" ? null : Number(value);
    else if (column === "abv") details.abv = Number(value);
    else details[column] = value;
  }
  return details;
}

/** The one row of a table that describes one whiskey, or the changes to one. */
function onlyRow(table: DataTable): Json {
  const rows = table.hashes();
  assert.equal(rows.length, 1, "the table describes one whiskey");
  return detailsOf(rows[0]!);
}

/** A whiskey to add: one with no age statement leaves the age out. */
function asNew({ age, ...details }: Json): Json {
  return age === null || age === undefined ? details : { ...details, age };
}

const VALID: Json = { name: "Talisker 10", distillery: "Talisker", country: "Scotland", type: "single_malt", age: 10, abv: 45.8 };

async function addWhiskey(world: ApiWorld, details: Json): Promise<Json> {
  const { status, body } = await world.call("POST", WHISKEYS, asNew(details));
  assert.equal(status, 201, `adding "${details.name}" to the inventory: ${JSON.stringify(body)}`);
  world.remembered.set(details.name, body);
  return body;
}

function idOf(world: ApiWorld, name: string): string {
  const whiskey = world.remembered.get(name);
  assert.ok(whiskey, `the scenario has not added a whiskey named "${name}"`);
  return whiskey.id;
}

/** Change a whiskey; one that was changed is remembered as it now is, under the name it now has. */
async function change(world: ApiWorld, name: string, changes: Json) {
  const reply = await world.call("PATCH", `${WHISKEYS}/${idOf(world, name)}`, changes);
  if (reply.status === 200) {
    world.remembered.set(name, reply.body);
    world.remembered.set(reply.body.name, reply.body);
  }
  return reply;
}

function expectStatus(world: ApiWorld, status: number) {
  assert.equal(world.last.status, status, `expected ${status}, got ${world.last.status}: ${JSON.stringify(world.last.body)}`);
}

function expectInvalid(world: ApiWorld, field?: string) {
  expectStatus(world, 400);
  const errors: Json[] = world.last.body.errors ?? [];
  assert.ok(errors.length > 0, "the problem lists what is invalid");
  if (field) {
    assert.ok(
      errors.some((e) => e.pointer === `/${field}` || e.message.includes(`'${field}'`)),
      `one of the errors points at ${field}: ${JSON.stringify(errors)}`,
    );
  }
}

/** A valid whiskey, or valid changes, made invalid in the way the sentence says. */
function withProblem(valid: Json, problem: string): Json {
  const missing = /^no (\w+)$/.exec(problem);
  if (missing) {
    const { [missing[1]!]: _left_out, ...rest } = valid;
    return rest;
  }
  const blank = /^a blank (\w+)$/.exec(problem);
  if (blank) return { ...valid, [blank[1]!]: "   " };
  const long = /^an? (\w+) of (\d+) characters$/.exec(problem);
  if (long) return { ...valid, [long[1]!]: "x".repeat(Number(long[2])) };
  const age = /^an age of ([\d.]+) years$/.exec(problem);
  if (age) return { ...valid, age: Number(age[1]) };
  const strong = /^an abv above (\d+)$/.exec(problem);
  if (strong) return { ...valid, abv: Number(strong[1]) + 0.1 };
  if (problem === "an unknown type") return { ...valid, type: "vodka" };
  if (problem === "a negative abv") return { ...valid, abv: -0.1 };
  if (problem === "an unexpected detail") return { ...valid, colour: "amber" };
  throw new Error(`no request is defined for ${problem}`);
}

// --- Given ------------------------------------------------------------------

Given("the inventory has these whiskeys:", async function (this: ApiWorld, table: DataTable) {
  for (const row of table.hashes()) await addWhiskey(this, detailsOf(row));
});

Given("the inventory has {int} more whiskeys", async function (this: ApiWorld, count: number) {
  for (let i = 1; i <= count; i++) await addWhiskey(this, { ...VALID, name: `Cask Sample ${String(i).padStart(2, "0")}` });
});

Given("staff have changed {string} to:", async function (this: ApiWorld, name: string, table: DataTable) {
  await change(this, name, onlyRow(table));
  expectStatus(this, 200);
});

// --- When -------------------------------------------------------------------

When("staff add this whiskey:", async function (this: ApiWorld, table: DataTable) {
  const details = onlyRow(table);
  const { status, body } = await this.call("POST", WHISKEYS, asNew(details));
  if (status === 201) this.remembered.set(details.name, body);
});

When("staff add another whiskey named {string}", async function (this: ApiWorld, name: string) {
  await this.call("POST", WHISKEYS, { ...VALID, name });
});

When(/^staff try to add a whiskey with (.+)$/, async function (this: ApiWorld, problem: string) {
  await this.call("POST", WHISKEYS, withProblem(VALID, problem));
});

When("staff fetch {string}", async function (this: ApiWorld, name: string) {
  await this.call("GET", `${WHISKEYS}/${idOf(this, name)}`);
});

When("staff list the whiskeys", async function (this: ApiWorld) {
  await this.call("GET", WHISKEYS);
});

When("staff change {string} to:", async function (this: ApiWorld, name: string, table: DataTable) {
  await change(this, name, onlyRow(table));
});

When(/^staff try to change "([^"]*)" to have (.+)$/, async function (this: ApiWorld, name: string, problem: string) {
  await change(this, name, withProblem({}, problem));
});

When("staff send no changes for {string}", async function (this: ApiWorld, name: string) {
  await change(this, name, {});
});

When(/^staff (fetch|change) a whiskey that is not in the inventory$/, async function (this: ApiWorld, action: string) {
  await act(this, action, randomUUID());
});

When(/^staff (fetch|change) the whiskey with id "([^"]*)"$/, async function (this: ApiWorld, action: string, id: string) {
  await act(this, action, id);
});

/** One valid request of each kind that names a whiskey by id. */
async function act(world: ApiWorld, action: string, id: string) {
  if (action === "fetch") await world.call("GET", `${WHISKEYS}/${id}`);
  if (action === "change") await world.call("PATCH", `${WHISKEYS}/${id}`, { abv: 46 });
}

// --- Then -------------------------------------------------------------------

Then("the whiskey is added", function (this: ApiWorld) {
  expectStatus(this, 201);
});

Then("the whiskey is returned", function (this: ApiWorld) {
  expectStatus(this, 200);
});

Then("the whiskey is recorded as:", function (this: ApiWorld, table: DataTable) {
  const recorded = Object.fromEntries(DETAILS.map((detail) => [detail, this.last.body[detail]]));
  assert.deepEqual(recorded, onlyRow(table));
});

Then("the response says where to fetch the new whiskey", async function (this: ApiWorld) {
  const created = this.last.body;
  const location = this.last.headers.get("location");
  assert.ok(location, "the response has a Location header");
  const { status, body } = await this.call("GET", location);
  assert.equal(status, 200);
  assert.deepEqual(body, created);
});

Then("the list is empty", function (this: ApiWorld) {
  expectStatus(this, 200);
  assert.deepEqual(this.last.body.items, []);
});

Then("the list is, in order:", function (this: ApiWorld, table: DataTable) {
  expectStatus(this, 200);
  assert.deepEqual(
    this.last.body.items.map((whiskey: Json) => whiskey.name),
    table.raw().map((row) => row[0]),
  );
});

Then("the inventory holds {int} whiskey(s)", async function (this: ApiWorld, count: number) {
  const { status, body } = await this.call("GET", `${WHISKEYS}?limit=100`);
  assert.equal(status, 200);
  assert.equal(body.items.length, count);
});

Then("{string} is still in the inventory, unchanged", async function (this: ApiWorld, name: string) {
  const { status, body } = await this.call("GET", `${WHISKEYS}/${idOf(this, name)}`);
  assert.equal(status, 200, `"${name}" is in the inventory`);
  assert.deepEqual(body, this.remembered.get(name));
});

Then("the whiskey is not found", function (this: ApiWorld) {
  expectStatus(this, 404);
});

Then("the request is refused because the name is taken", function (this: ApiWorld) {
  expectStatus(this, 409);
});

Then("the request is refused as invalid", function (this: ApiWorld) {
  expectInvalid(this);
});

Then("the request is refused as invalid, pointing at {string}", function (this: ApiWorld, field: string) {
  expectInvalid(this, field);
});

// --- Paging -------------------------------------------------------------------

When("staff list the whiskeys {int} at a time", async function (this: ApiWorld, size: number) {
  this.remembered.set("page query", `limit=${size}`);
  await this.call("GET", `${WHISKEYS}?limit=${size}`);
});

When("staff list the next page", async function (this: ApiWorld) {
  const cursor = this.last.body?.next_cursor;
  assert.ok(cursor, "the previous page said there are more whiskeys to list");
  await this.call("GET", `${WHISKEYS}?${this.remembered.get("page query")}&cursor=${encodeURIComponent(cursor)}`);
});

When("staff list the whiskeys from the page marker {string}", async function (this: ApiWorld, cursor: string) {
  await this.call("GET", `${WHISKEYS}?cursor=${encodeURIComponent(cursor)}`);
});

Then("the list holds {int} whiskeys", function (this: ApiWorld, count: number) {
  expectStatus(this, 200);
  assert.equal(this.last.body.items.length, count);
});

Then("there are more whiskeys to list", function (this: ApiWorld) {
  assert.equal(typeof this.last.body.next_cursor, "string", "the page has a next_cursor");
});

Then("there are no more whiskeys to list", function (this: ApiWorld) {
  assert.equal(this.last.body.next_cursor, null);
});

Then("the page marker is refused", function (this: ApiWorld) {
  expectStatus(this, 400);
});

// --- Changes that arrive together -----------------------------------------------

When("staff add this whiskey twice at once:", async function (this: ApiWorld, table: DataTable) {
  const whiskey = asNew(onlyRow(table));
  const replies = await Promise.all([this.call("POST", WHISKEYS, whiskey), this.call("POST", WHISKEYS, whiskey)]);
  this.remembered.set("statuses", replies.map((reply) => reply.status));
});

When("staff rename {string} and {string} to {string} at once", async function (this: ApiWorld, first: string, second: string, name: string) {
  const replies = await Promise.all([first, second].map((whiskey) => this.call("PATCH", `${WHISKEYS}/${idOf(this, whiskey)}`, { name })));
  this.remembered.set("statuses", replies.map((reply) => reply.status));
});

Then("one request succeeds and the other is refused because the name is taken", function (this: ApiWorld) {
  const statuses: number[] = this.remembered.get("statuses");
  assert.equal(statuses.length, 2);
  assert.equal(statuses.filter((status) => status === 409).length, 1, `one of ${JSON.stringify(statuses)} is refused`);
  assert.equal(statuses.filter((status) => status === 200 || status === 201).length, 1, `one of ${JSON.stringify(statuses)} succeeds`);
});

// --- Who is calling ---------------------------------------------------------------

// The sentences say "staff ..." throughout, so scenarios run signed in as staff
// unless a step says otherwise. Each scenario has a member of staff of its own:
// the rate limit counts each caller's calls, and one scenario's must not be
// refused for another's.
Before(function (this: ApiWorld) {
  this.caller = `staff-${randomUUID()}`;
});

/** Make calls with nobody signed in, then put staff back for the steps that follow. */
async function anonymously<T>(world: ApiWorld, work: () => Promise<T>): Promise<T> {
  const staff = world.caller;
  world.caller = undefined;
  try {
    return await work();
  } finally {
    world.caller = staff;
  }
}

When("someone who is not signed in tries to add this whiskey:", async function (this: ApiWorld, table: DataTable) {
  await anonymously(this, () => this.call("POST", WHISKEYS, asNew(onlyRow(table))));
});

When("someone who is not signed in tries to change {string} to:", async function (this: ApiWorld, name: string, table: DataTable) {
  await anonymously(this, () => change(this, name, onlyRow(table)));
});

When("someone who is not signed in lists the whiskeys and fetches {string}", async function (this: ApiWorld, name: string) {
  const id = idOf(this, name);
  const statuses = await anonymously(this, async () => [(await this.call("GET", WHISKEYS)).status, (await this.call("GET", `${WHISKEYS}/${id}`)).status]);
  this.remembered.set("statuses", statuses);
});

Then("they are asked to sign in", function (this: ApiWorld) {
  expectStatus(this, 401);
});

Then("every one of those requests succeeds", function (this: ApiWorld) {
  assert.deepEqual(this.remembered.get("statuses"), [200, 200]);
});
