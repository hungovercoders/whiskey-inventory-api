# Testing

> **For** whoever is implementing an API or reading a failed CI run. **When** a gate fails, or you want to run or poke at the API locally.

## The gates

Each gate fails for one reason and says what it is:

- **`skeleton:check`** - a skeleton file differs from `skeleton.lock`. The
  skeleton is the same for every API, so implementing a spec should never
  change it; see [Changing the skeleton](../CONTRIBUTING.md#what-you-do-not-change).
  A component removed with `task component:remove` is expected to be
  missing; one of its files coming back by hand is not.
- **`docs:check`** - `AGENTS.md`, a skill, the README or a guide is over its
  line budget, a guide does not say who it is for, or a link is broken; see
  [What gets documented](../CONTRIBUTING.md#what-gets-documented).
- **`skills:check`** - a skill in `.claude/skills/` is not listed in
  `skills.json`, a listed one is missing, a copied one was edited, or its
  source has moved to a newer commit than the copy; run `task skills:fetch`
  and commit.
- **`spec:check`** - no operations, an operation without an `operationId`, an
  operation no scenario is tagged for, a tag naming an operation that does not
  exist, or a file whose version, paths or `operationId`s are not its major's.
- **`spec:lint`** - the contract breaks a rule in `rules/house.yaml` or
  `.spectral.yaml`. Warnings fail as well as errors.
- **`spec:compat`** - a major changed since it was last published and its
  `info.version` does not say so: a breaking change (it belongs in the next
  major's file), an API change without a new minor, an edit without a new
  version, or a major deleted that was not published deprecated.
- **`slo:check`** - an SLO in `specs/slos` that is not valid OpenSLO, that
  the template cannot measure, or that names an operation the contract lacks.
<!-- component:asyncapi:start -->
- **`asyncapi:check`**, **`asyncapi:lint`**, **`asyncapi:compat`**,
  **`asyncapi:examples:check`** - the same four failures for
  `specs/contracts/asyncapi.v<N>.yaml` as `spec:check`, `spec:lint`, `spec:compat` and
  `http:check` have for the OpenAPI contract; see
  [Messages and events](spec.md#messages-and-events-the-asyncapi-contract).
  Without that file they have nothing to do.
<!-- component:asyncapi:end -->
- **`http:check`** - `http/contract.http` no longer matches the contract; run
  `task http:generate` and commit it.
- **`readme:check`** - the contract describes an API but `README.md` still
  describes the template, or its API section is out of date; run
  `task readme:generate` and commit it.
- **`test:unit`** (`test/routes.test.ts`) - an operation in the contract with
  no file in `src/operations/`, or one that is still the stub `task scaffold`
  wrote.
- **`features`** - an undefined step, a failed assertion, or *any* response
  whose status, content type or body is not what the contract documents for
  that operation.
- **`responses:check`** - a response the contract documents that no scenario
  was answered with, so the contract promises an outcome the behaviour spec
  never shows. Add the scenario, or remove the response. Runs in `acceptance`,
  after the features. Not required: 5XX, `default`, and a 400 on an operation
  that takes no input.
- **`infra:validate`** - Wrangler refuses the generated config, or cannot
  bundle the Worker for it: the dry run of a deploy, with no account.
<!-- component:consume:start -->
- **`consume:check`** - a `receive` operation of the AsyncAPI contract that
  no scenario delivered a message to, so the contract says the API accepts
  something the behaviour spec never shows. Runs in `acceptance`, after the
  features. `test:unit` (`test/consumers.test.ts`) fails for a `receive`
  operation with no file in `src/consumers/`, or one that is still a stub.
<!-- component:consume:end -->
<!-- component:publish:start -->
- **`publish:check`** - an event of the AsyncAPI contract (a `send`
  operation) that no scenario saw published. Every event published while
  the scenarios run is also held to the contract, looked at or not. Runs in
  `acceptance`, after the features.
<!-- component:publish:end -->
<!-- component:data:start -->
- **`data:lint`, `data:check`, `data:compat`** - the data contract is not
  valid ODCS or breaks a house rule; disagrees with the AsyncAPI contract or
  leaves out what the infrastructure reads; or changed without its version
  saying so. **`data:test`**, in `acceptance` after the features - an event
  the scenarios published never landed in R2, or the data that landed
  breaks the contract. See [Events as data](data.md#gates).
<!-- component:data:end -->
- **`check`** - not a gate of its own: the fast gates above for the stage in
  `.stage`, which the pre-push hook runs (`task hooks:install`). `template`
  checks the skeleton and docs; `spec` adds the spec gates; `implemented`
  adds the unit tests, typecheck and `steps:check`. `task stage -- <stage>`
  moves on once that stage's gates pass. `task ci` ignores the stage. CI
  runs it too, as the `stage` job: green at every stage, while `ci` is red
  until the API is implemented.
- **`steps:check`** - a step definition that no sentence in the feature
  files uses any more. Delete it: the behaviour it described has left the spec.
- **`contract:fuzz`** - a generated request that produced a 5xx, an
  undocumented status, or a body that does not match its schema. The seed is
  fixed, so a failure reproduces.

The router validates every incoming request against the contract before your
code runs, so the 400 responses are the contract's, not hand-written checks.

## Exploring the API by hand

For poking at the API - as opposed to testing it - the template uses plain
`.http` files and [httpYac](https://httpyac.github.io) to send them. A
`.http` file is just the request as text, so it diffs, reviews and lives in
the repository like any other source, and the same file works from the
command line, in VS Code (the httpYac extension) and in JetBrains IDEs (the
built-in HTTP client).

You do not have to write any to start: `http/contract.http` is generated from
the contract, with one ready-to-send request per operation, filled in from
the contract's examples.

```sh
task http                      # pick a request and send it to the local stack (run `task dev` first)
ENV=mock task http             # ...to the mock instead (run `task mock` first) - works in the spec phase
ENV=cloudflare task http       # ...to a deployed stack
task http -- --name create_thing     # one request, by operationId
task http -- --all                   # every request in turn
```

| Environment | Sends to | Caller |
| --- | --- | --- |
| `mock` | Prism, `http://127.0.0.1:4010` | any token |
| `local` | the running `task dev`: its URL, from `.local/stack.json` | a token `task dev` minted, as the caller `explorer` |
| `cloudflare` | your deployed API | a real token |

Environments are in `http/http-client.env.json`. For `cloudflare`, put your stack's
`base_url` and a `token` in `http/http-client.private.env.json`, which is
never committed:

```json
{ "cloudflare": { "base_url": "https://my-api.my-account.workers.dev", "token": "eyJ..." } }
```

`http/contract.http` is committed, so the requests can be read on GitHub and
run straight after cloning. When the contract changes, run
`task http:generate` and commit the result; `task ci` fails (`http:check`)
if the two have drifted. Keep requests of your own - a sequence that reproduces a bug, a
demo - in other files in `http/`; `task http` offers those too. These files
are for exploring. What the API must do belongs in a feature file, where it
is checked on every run.

## The local stack

Local runs and CI run the Worker in [workerd](https://github.com/cloudflare/workerd),
the Workers runtime itself, with every binding its Wrangler config names.
`local/stack.mjs` starts it through Wrangler's own test harness from the
config that deploys (`src/generated/wrangler.json`) and the bundle
`task build` made, applies `migrations/` to its database, runs the command
it was given, and stops it. Nothing needs installing beyond `mise install`,
on any platform, and nothing needs a Cloudflare account.

- **Version:** workerd comes with `wrangler`, pinned in `package-lock.json`,
  so every run tests on the same runtime and a release that changes a result
  arrives as a pull request from Renovate, not a surprise.
- **A stack of its own, every run:** each starts empty on ports of its own,
  so `task ci` runs beside a `task dev` that is still up.
- **Behind the API:** the stack serves a local admin endpoint, on this
  machine only, which reaches the Worker's own bindings: the scenarios empty
  the database through it, and `task db:query`, `task logs` and the queue,
  event and data tasks talk to the stack `task dev` has up.
- **Signed-in callers:** `node local/token.mjs <name>` signs a token with a
  key made for this machine (`.local/jwt.json`). The Worker verifies it as
  it does a real issuer's - signature, issuer, audience, expiry.
- **Who owns it:** nothing starts until `owner.json` says the stack's
  `domain` and `team`, here as when it is deployed.
- **Telemetry:** the tasks turn Wrangler's usage telemetry off
  (`WRANGLER_SEND_METRICS=false`).
- **Your shell's `NODE_OPTIONS`:** Task lets the shell's value stand over the
  Taskfile's, which loads TypeScript (`--import tsx`). If yours is set, add
  `--import tsx` to it.

### How close to production the tests are

Every run of `features`, `contract:fuzz` or `acceptance` builds this stack
from scratch and throws it away:

| Layer | In the tests | Same as production? | Known from |
| --- | --- | --- | --- |
| Worker code | `dist/worker.js`, the bundle Wrangler makes for a deploy | Yes - the same build | the build |
| Runtime | workerd, at the pinned version | Yes - the runtime Cloudflare runs, without its network around it | the scenarios |
| Configuration | The generated Wrangler config, read by Wrangler's harness | Same file; resources are made locally, not by a deploy | `infra:validate`, every run |
| D1 | A local D1 database, `migrations/` applied | Same engine (SQLite); one location, no replication | the scenarios |
| Sign-in | The router verifies each token against a local key | Yes, but for whose keys | the scenarios |
| Rate limit | The rate limiting binding, counted exactly | Deployed, counts are per location and catch up a moment late | the scenarios |
<!-- component:consume:start -->
| Queue | Cloudflare Queues in workerd: batches, retries and the dead-letter queue as configured | Simulated. Locally a batch is handed over, and a failed message offered again, in a second | the scenarios |
<!-- component:consume:end -->
<!-- component:publish:start -->
| Events | The outbox in D1, the forwarder, and the events queue; scenarios read what the outbox marks published | Simulated queue. Nothing consumes the events queue locally; the schedule does not run by itself | the scenarios, `publish:check` |
<!-- component:publish:end -->
<!-- component:data:start -->
| Data | A local R2 bucket; `data:test` reads a private copy of what landed, and runs the compaction | Simulated. Locally R2 does not speak S3's API, so the data is read through the admin endpoint | `data:test` |
<!-- component:data:end -->
| Alerts | The schedule's checks run when asked; nothing is sent | No webhook locally | `test/alerts.test.ts` |

Nothing stands in for the Worker: every request in a scenario or a fuzz run
is an HTTP request to it, and on to its database. What only a real deploy
proves is your identity provider's tokens, the account's limits, and what
Cloudflare's network adds - caching, WAF, custom domains.

The code runs on the Workers runtime, not Node, though a unit test runs in
Node: a Node API workerd lacks, or code made at runtime (`eval`,
`new Function`), passes there and fails on the stack. The scenarios are what
prove an operation works.

A request takes milliseconds, so the scenarios and the fuzz run take tens of
seconds between them, and the stack is up in a second or two. When a run
fails, `local/stack.mjs` prints the errors the Worker logged and the end of
its log.
