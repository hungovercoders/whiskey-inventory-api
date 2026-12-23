---
name: implement-api
description: Implement, or bring up to date, the Cloudflare Workers API described by the BDD feature files and the contracts in specs/ (OpenAPI for HTTP; where present, AsyncAPI for messages and events and a data contract for events kept in R2), driven test-first by the template's deterministic gates until `task ci` is green. Use for the first build from a spec and for every change after it - whenever specs/ has changed (a new operation, a changed rule, a bug's failing scenario, something removed) and the implementation must catch up.
---

# Implement the API from its features and contract

You are given the spec, and it is the whole requirement:

- **`specs/features/*.feature`** - the behaviour: what the API does, in business language.
- **`specs/contracts/openapi.v<N>.yaml`** - the HTTP contract, a file per live major, all served at once.
- **`specs/contracts/asyncapi.v<N>.yaml`** and **`specs/contracts/datacontract.v<N>.yaml`**, where the API has
  them: messages taken, events published, those events as data (workflow step 1).

If the user passes paths to these files instead (`/implement-api <openapi> <features dir>`),
copy them to `specs/contracts/openapi.v<major>.yaml` and `specs/features/` first. That is the
user supplying the spec, and the one time you write to `specs/`.

Your job is to make `task ci` green without changing what the specs say.
`task ci` is the definition of done - not your reading of the code.

## Generate before you write

**Anything a command can derive from the specs is produced by that command,
never written by you**: generated output is the same every time and cannot
drift from the spec. Your judgement is for what no tool can derive - the
behaviour inside each operation and each step.

| Derived from the specs by a command | Command |
| --- | --- |
| Types for every operation, request and response | `task generate` |
| The runtime contract the router validates against | `task generate` |
| The route table wiring each `operationId` to its function | `task generate` |
| A typed file for every operation, answering 501 until implemented | `task scaffold` |
| A typed pending step for every sentence in the feature files | `task scaffold` |
| A request for every operation, for exploring by hand | `task http:generate` |
<!-- component:asyncapi:start -->
| For `specs/contracts/asyncapi.v<N>.yaml`: a typed stub per message received, a typed function per event published | `task scaffold`, `task generate` |
<!-- component:asyncapi:end -->

So: never write or edit a route table, a type that mirrors the contract or an
operation's signature by hand, and never write a step definition from
scratch - start from the one `task scaffold` generated (merging and renaming
them is expected; see workflow step 5). Use each major's types from
`src/generated/api.v<N>.d.ts` (`components["schemas"]["Thing"]`) rather than
declaring your own, and re-run the command when the specs change. Before
creating any file, ask whether a command already produces it. Something
mechanical that no command covers is a gap in the template: report it.

## The skeleton is already built - do not build it again

This repository is a template. Everything that is the same for every API was
solved once and is already here: the Worker's entry point and router
(`src/worker.ts`, `src/lib/`), request validation, error responses,
authentication, rate limits, logging, the database binding, the local stack
(`local/`), the test harness (`steps/world.ts`), the gates and generators
(`Taskfile.yml`, `scripts/`, `rules/`, `test/routes.test.ts`), CI and the
Wrangler config (`wrangler.jsonc`).

You bring only the business logic the specs describe. That means you write:

- the body of each step in `steps/` (`task scaffold` writes the outlines)
- the body of each operation in `src/operations/<operationId>.ts` (likewise)
<!-- component:consume:start -->
- the body of each consumer in `src/consumers/<operation>.ts` (likewise)
<!-- component:consume:end -->
- `src/domain/`, `src/store/`, the database's schema in `migrations/`, and
  their unit tests in `test/`

`task skeleton:check` enforces this: it is the first gate in `task ci` and
fails if any skeleton file differs from `skeleton.lock`. If it fails, undo
your change to the file it names. Never run `task skeleton:lock` yourself and
never edit `skeleton.lock` - accepting a skeleton change is the user's decision.

Do not regenerate, restructure, "improve" or replace anything else, or add a
framework, another router, validator, test runner or build tool. If the
skeleton cannot express something the specs need (another binding, say), make
the smallest change and tell the user what and why: the template may need it.

## Rules

1. **`specs/` is read-only.** Never edit the contract or a feature file to make a
   gate pass. Tell two cases apart:
   - **The specs contradict each other, or a scenario cannot be satisfied** -
     stop and ask the user, quoting the scenario and the operation.
   - **The specs are silent** on a detail (whether a name is stored trimmed,
     whether a child record changes its parent's `updated_at`) - make the most
     reasonable choice, carry on, and list every such choice in your final
     report.
2. **Never weaken a gate.** The gates are how you find out whether you are
   right; they give the same answer every time. Do not edit `Taskfile.yml`,
   `cucumber.mjs`, `scripts/`, `tools/`, `rules/`, `.spectral*.yaml`,
   `test/routes.test.ts`, `.github/workflows/`, `local/`
   or the contract checks in `steps/world.ts` and `src/lib/contract.ts`; do not
   skip, tag out or mark scenarios pending.
3. **Steps go through the front door.** Step definitions call the API with
   `this.call(...)` only - no reading the database, no importing `src/` (a type
   included: the harness in `steps/` exports them). `call`
   already fails the step if a response breaks the contract, so steps assert
   behaviour - status, values, order, and what an error says is wrong - and
   leave the shape of bodies to the contract.
4. **The contract does the validating.** The router validates every request
   against the contract before your operation runs and answers 400 itself.
   Do not re-check in operations what the contract's schemas already say.
   Implement only what a schema cannot express: uniqueness, existence, state
   rules, and values that are opaque to the contract, such as a cursor that
   must be one this API issued. Answering 400 from an operation for those is
   right, when the contract documents 400.
5. **Errors are problems.** Throw `HttpProblem(status, title, detail)` from
   `src/lib/problem.ts`; only use statuses the contract documents for that
   operation.

## Workflow

Work in this order. Run the named gate after each step and read its output -
it tells you exactly what is missing.

1. **Read the specs.** Read `specs/contracts/openapi.v<N>.yaml` and every feature file in
   full. List the operations (by `operationId`) and, for each, the scenarios
   tagged `@operation:<operationId>`. Read `skills.json`: use its skills
   where they fit, and ask the user before adding one for an integration that
   has none (`task skills:add`); never add one unasked.
   <!-- component:consume:start -->
   For a `receive` operation in `specs/contracts/asyncapi.v<N>.yaml`, also follow [messages.md](messages.md).
   <!-- component:consume:end -->
   <!-- component:publish:start -->
   For a `send` operation there, also follow [events.md](events.md).
   <!-- component:publish:end -->
   <!-- component:data:start -->
   With a `specs/contracts/datacontract.v<N>.yaml`, also read [data.md](data.md).
   <!-- component:data:end -->
2. **`task spec:check` and `task spec:lint`** must pass before you write code.
   If `spec:check` fails the spec is incomplete (an operation with no
   scenario, an unknown tag, an invalid document); if `spec:lint` fails the
   contract breaks a standard in `rules/house.yaml` or `.spectral.yaml`.
   Either way report the output to the user - do not fix the spec yourself,
   and never relax or disable a rule. The same goes for `task spec:compat`:
   a failure there is a contract change that is not versioned, which is the
   user's to resolve (the `write-spec` skill covers it). If `task http:check`
   or `task readme:check` fails, a committed file generated from the contract
   is out of date: run `task http:generate` or `task readme:generate` and
   commit the result.
3. **`task scaffold`** - generates the types, runtime contract and route
   table (`src/generated/`), then writes a typed stub for every operation
   that has no file (`src/operations/<operationId>.ts`) and a typed pending
   step for every sentence with no step definition (`steps/scaffold.ts`).
   It never overwrites, so re-run it whenever the specs change.
4. **See it red.** Run `task test:unit`: `test/routes.test.ts` lists the
   operations that are still stubs. That list is your backlog; an operation
   leaves it when you implement it and delete its `@scaffold` line.
5. **Implement the steps** `task scaffold` wrote. Each is one sentence from
   the feature files with its pattern and typed arguments; replace
   `return "pending"` with the calls and assertions, and give the arguments
   real names. The generator cannot tell that two sentences are one step, so:
   - sentences that differ only in wording ("a stout" / "an ipa", "1 rating" /
     "2 ratings") arrive as separate stubs - merge them into one pattern,
     with cucumber's alternation (`a/an`) and optional text (`rating(s)`);
   - a sentence with a variable number of values ("rated 5, 4 and 4") needs a
     regular expression instead of a cucumber expression;
   - check for ambiguity after merging - two patterns that both match a
     sentence fail the run.
   Move the steps into files of your own naming and delete
   `steps/scaffold.ts` when it is empty; commit your step files.
   `NODE_OPTIONS="--import tsx" npx cucumber-js --dry-run` (after
   `task scaffold`, which generates what the harness imports) must report
   no undefined and no ambiguous steps. See
   [Writing steps](#writing-steps).
6. **Implement the operations, in dependency order.** Scenarios rarely use
   one operation: most need a "create" in a Given and a "get" or "list" in a
   Then. Start with the operations other scenarios depend on, then the rest.
   - Fill in the stub in `src/operations/<operationId>.ts` and delete its
     `@scaffold` line; keep the generated signature. See
     [Writing operations](#writing-operations). There is nothing to register:
     the route table is generated.
   - Put rules that need no I/O in `src/domain/`, the database's schema in
     `migrations/` and access to it in `src/store/`; see [Storing data](#storing-data).
   - `task features -- --tags @operation:<operationId>` runs the scenarios
     tagged for one operation. Expect them to stay red until the operations
     they also use exist.
7. **`task features`** - every scenario green, strict. First `task owner`: nothing
   runs until `domain` and `team` are set in `owner.json`. Ask for a missing
   one - never guess.
   `task acceptance` then runs `responses:check`: a response the contract
   documents that no scenario received is a gap in the spec, not the code.
   Report it to the user; do not write a scenario or drop the response yourself.
8. **`task contract:fuzz`** - schemathesis sends generated requests, valid and
   invalid, and checks every response against the contract. A failure here is
   a real input your code mishandles (usually a 500, or a status the contract
   does not document): fix the code, never the check. See
   [what the fuzzer sends](gates.md#what-the-fuzzer-sends).
9. **`task ci`** - all gates, in CI order. Done only when this exits 0. Then
   run `task stage -- implemented` and commit `.stage`, so the pre-push hook
   checks the code from now on. Report the final output, and every choice
   you made where the specs were silent.

## When the spec has changed

The same workflow serves every change after the first build; behaviour never changes in the
code alone. Start from what changed in `specs/`, then follow [changing.md](changing.md).


## Writing operations

- **`context`** - `path`, `query` and `body` are typed from the contract and
  already validated. Path and query values are converted to the types the
  contract declares, and a `default` in the contract is filled in when the
  caller omits the parameter. The generated type still marks such a parameter
  optional; assert it (`context.query.limit!`) rather than restating the
  default in code. `context.caller` is who is calling (see below);
  `context.log` writes structured lines - use it, not `console`. The router
  already logs every request and any unexpected error. `context.request` is
  the `Request`, `context.env` the Worker's bindings and `context.ctx` its
  `ExecutionContext`; an operation rarely needs any of them.
- **Answering** - return `json(status, body, headers?)` or `noContent()` from
  `src/lib/problem.ts`; the return type is `Result`. Set response headers such
  as `location` through `headers`; a `location` is a path from the API's root,
  its major first (`/v0/things/<id>`), which a step can pass straight to `this.call`. Throw
  `HttpProblem` for errors (rule 5).
- **Authentication** is already enforced for every operation the contract
  secures: never check tokens yourself. `context.caller` is always set on a
  secured operation and undefined otherwise; use it for rules about *what* a
  caller may do, and answer 403 with a problem when they may not.
- **Helpers** - shared code may sit beside what uses it: `src/operations/` for
  helpers shared by operations, `src/domain/` for rules. Only a file named
  after an `operationId` is an operation.
- **Unit tests** go in `test/<name>.test.ts` (vitest). Test `src/domain/`.
  Do not unit-test `src/store/` with mocks: the features exercise it against
  D1 in workerd, which is the test that counts.

### The 400 the router sends

Steps that assert *what* was wrong need to know its shape. A request that
breaks the contract gets `application/problem+json`:

```json
{ "type": "about:blank", "title": "Bad Request", "status": 400,
  "detail": "The request does not satisfy the contract.",
  "errors": [{ "in": "body", "pointer": "/price", "message": "must be <= 20" }] }
```

`in` is `path`, `query` or `body`; `pointer` is a JSON pointer to the value
(`/name`, or `/thing_id` for a parameter). Two cases have an **empty**
`pointer` and name the field only in `message`: a missing required property
(`must have required property 'name'`) and an unexpected one
(`must NOT have additional properties`). An `HttpProblem` you throw has no
`errors`.

## Writing steps

- **`this.call(method, path, body?)`** sends the request, checks the response
  against the contract, and **returns** `{ status, headers, body }`. It also
  sets `this.last`, which a later call overwrites: when a step makes several calls,
  or several at once with `Promise.all`, use the returned replies. **`this.flood(method,
  path)`** calls more often than the contract's `x-rate-limit` allows, counts answers by status and
  waits for the period to pass: give its step a timeout longer than `period_seconds`.
- **`this.remembered`** is a `Map<string, any>` for anything a later step needs: a record a
  Given created (by name), the replies of concurrent calls, the query a "next
  page" step must repeat. Do not edit `steps/world.ts`.
- **Callers** - set `this.caller = "<subject>"` before a call to make it as
  that caller; leave it undefined to call anonymously. Subjects are letters,
  digits and `. _ @ -`. It only matters for operations the contract secures.
  A scenario about an anonymous caller often still needs a Given to set data
  up as a signed-in one: set `this.caller` for the Given's calls and restore
  it afterwards.
- **Each scenario starts from an empty database**: the schema, and no rows.
- Step files are every `steps/**/*.ts`; a file of shared helpers there is fine.

## Storing data

The data is in D1: `db()` from `src/lib/d1.ts`, with a schema you write as
SQL in `migrations/`. Before writing `src/store/`, read [store.md](store.md):
migrations, listing and paging, atomic changes, and the retry a write that
depends on what was read needs.

## Running the gates, and what the fuzzer sends

The scenarios and the fuzz run call the built Worker in workerd, the Workers runtime, which is
not Node; the fuzzer sends what the contract allows and more. Read [gates.md](gates.md) first.

## What the gates prove

Each gate fails for one reason and says what it is; `docs/testing.md` lists
them all under "The gates".
