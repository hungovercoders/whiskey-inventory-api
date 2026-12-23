# template-cloudflare-api

[![template](https://github.com/hungovercoders/template-cloudflare-api/actions/workflows/template.yml/badge.svg?branch=main)](https://github.com/hungovercoders/template-cloudflare-api/actions/workflows/template.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Use this template](https://img.shields.io/badge/use%20this-template-2ea44f.svg)](../../generate)

**Describe your API. Get it built, tested and deployable on Cloudflare.**

[Start here](#start-here) · [Architecture](#the-architecture-you-get) · [What you get](#what-you-get) ·
[Why a template](#why-a-template-not-a-prompt) · [How it works](#how-it-works) · [See it working](#see-it-working) ·
[Tasks](#everyday-tasks) · [Layout](#where-things-are) · [Guides](#guides)

A template for Cloudflare Workers APIs where you write only what makes the API
yours: what it does, in plain-language scenarios, and what it looks like, in
a contract. Everything else is already here, and an AI agent fills in the
business logic until every check passes.

You write this:

```gherkin
@operation:create_beer
Scenario: Adding a beer to the catalogue
  When staff add the beer "Morning After", an ipa at 5.6% abv
  Then the beer is added
  And the response says where to fetch the new beer
```

The agent writes the logic: one small function per operation, and the glue
for your sentences. From the example, shortened:

```ts
export async function create_beer_v0({ body }: Context<"create_beer_v0">) {
  const beer = { id: randomUUID(), name: body.name.trim(), style: body.style, abv: oneDecimal(body.abv) };
  await putNewBeer(beer);
  return json(201, toBeer(beer), { location: `/v0/beers/${beer.id}` });
}
```

`task ci` then runs your scenarios against the built Worker, in workerd -
the Workers runtime - with its real database, queues and bucket, and says
whether it is finished.

## Start here

### 1. Set up your machine (once)

You need [mise](https://mise.jdx.dev), which installs every other tool - Node,
Task, uv - at the versions in `mise.toml`, so your machine and CI run the
same ones. Nothing else: the Workers runtime comes with the npm dependencies.

| | macOS | Linux (and Windows, in [WSL 2](https://learn.microsoft.com/windows/wsl/install)) |
| --- | --- | --- |
| Install mise | `brew install mise` | `curl https://mise.run \| sh` |
| Put it on your shell | `echo 'eval "$(mise activate zsh)"' >> ~/.zshrc` | `echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc` |

Then open a new terminal, so the shell picks mise up. Check it with
`mise --version`.

### 2. See the example running

Before building your own, run the finished example - the Beer Catalogue API:

```sh
git clone https://github.com/hungovercoders/template-cloudflare-api.git && cd template-cloudflare-api
mise trust && mise install
task example -- beer-catalogue implementation      # made in .local/examples/, a repository of its own
cd .local/examples/beer-catalogue-implementation && mise trust
```

**Terminal 1** - start the API, and leave it running:

```sh
task dev
```

It builds the Worker, starts it in workerd with every binding its Wrangler
config names, and applies `migrations/` to its database. Then it prints the
API's URL and a token. `Ctrl-C` stops it and throws the stack away; the next
`task dev` starts clean.

**Terminal 2** - use it, in that same folder:

```sh
task http          # pick a request from http/contract.http and send it
task resources     # list what the stack is made of - ENV=cloudflare for a deployed one
task events:tail   # follow the events the API publishes
task data:query    # query the events kept in R2, with SQL
```

**Run every check** - what CI runs, a few minutes:

```sh
task ci            # starts a stack of its own, so it runs beside task dev
```

**macOS, Linux and CI** run the same tasks on the same workerd, the version
`package-lock.json` pins through `wrangler`. No Cloudflare account is needed
until you deploy.

### 3. Build your own

1. **Create your repository.** Click *Use this template* on GitHub, leave
   "Include all branches" unticked, clone it, then run `mise trust && mise install`.
2. **Write the spec.** In [Claude Code](https://claude.com/claude-code), the
   AI agent that works with you here, run `/write-spec`. It asks what the API
   should do, drafts the scenarios and contracts with you, and checks them.
   Prefer to write it yourself? [By hand](docs/spec.md#writing-it-by-hand).
3. **Make it yours.** Run `task adopt` once. It removes what is only about
   the template and replaces this README with one that describes your API.
4. **Have it built.** Run `/implement-api`. The agent generates what follows
   from the spec, writes the logic, and works until `task ci` is green. It
   may not edit your spec, weaken a check or rebuild the template.
5. **Deploy when you are ready.** `task deploy NAME=my-api`, or let CI deploy
   `main` ([Deploying](docs/deploying.md#deploy)). Nothing deploys until you
   opt in.

## The architecture you get

One service, every way in and out of it described by a contract:

```mermaid
flowchart TB
  caller(["API callers"]) <-->|"HTTP (OpenAPI)"| api["Worker: router (sign-in, rate limit, validation), your operations"]
  api --> db[("D1: your data and the outbox")]
  %% component:consume:start
  sender(["Other services"]) -->|"messages (AsyncAPI)"| queue[["Queue"]]
  queue --> consumer["Worker: your consumers"]
  queue -.->|"after retries"| dlq[["Dead-letter queue"]]
  dlq -.-> consumer
  consumer --> db
  %% component:consume:end
  %% component:publish:start
  db -->|"outbox"| forwarder["Worker: forwarder"]
  forwarder -->|"events (AsyncAPI, CloudEvents)"| events[["Events queue"]]
  events --> subscriber(["Subscribers"])
  %% component:publish:end
  %% component:data:start
  forwarder --> raw[("R2: raw JSON")]
  schedule["Cron trigger: daily"] --> compactor["Worker: compactor"]
  raw --> compactor --> parquet[("R2: Parquet, a file per event type and day")]
  raw & parquet -->|"data contract (ODCS)"| analyst(["Analysts: DuckDB, Harlequin"])
  %% component:data:end
```

It is one Worker: the boxes marked Worker are its handlers. A queue has one
consumer, so each subscriber has a queue of its own (`subscribers.json`).

| Interface | Direction | Contract | Optional |
| --- | --- | --- | --- |
| HTTP API | in and out | `specs/contracts/openapi.v<N>.yaml` | no |
| Messages from a queue | in | `specs/contracts/asyncapi.v<N>.yaml`, `receive` | yes |
| Events on a queue | out | `specs/contracts/asyncapi.v<N>.yaml`, `send` | yes |
| Events as data in R2 | out | `specs/contracts/datacontract.v<N>.yaml` | yes |

Each part brings its bindings, alerts and logs. An API that does not
need an optional part removes it, and can bring it back later:
`task component:list`.

## What you get

**An HTTP API that holds to its contract**

- Routing, request validation and standard error responses (RFC 9457).
- Sign-in, from the contract's `security`.
- Types, the route table and a stub for every operation, generated.
- A mock of the contract your consumers can call before anything is built.

**Messages in, events out - only if you need them**

- A queue with retries and duplicate handling: one function per message.
- Events published with the change they describe: `outbox(event)` in a write.
- Those events kept in R2 and compacted daily to typed Parquet, both tested
  against a data contract, with DuckDB and Harlequin to query them.

**Tests that mean something**

- Your scenarios run against the built Worker in workerd, with the bindings
  its own Wrangler config names, through Wrangler's own test harness.
  Nothing is mocked.
- Every response is checked against the contract, and the API is fuzzed.

**Ready for production**

- One Wrangler config for the whole stack, which says whose it is.
- SLOs the Worker holds itself to, alerts each with a runbook entry, and
  structured logs.
- CI on GitHub Actions, and deployment with one scoped token.

## Why a template, not a prompt

Every API needs the same router, test harness, pipeline and configuration. That
should be built once, not regenerated slightly differently by AI each time.

- **Known problems stay solved.** Asking an agent to work them out again
  costs tokens and review time on every project. AI works only on what is
  new: your business logic.
- **The spec is the prompt and the test.** The files that tell the agent what
  to build are run against what it built, so "done" has one answer.
- **Generate before you write.** Anything a command can derive from the spec
  comes from that command: identical every time, and it cannot drift.
- **Every API looks the same.** Seen one, seen them all.

If you catch yourself asking AI for a router, a test harness or a pipeline
here, stop: it exists. If something every API needs is missing, add it to
the template once, not to one API.

## How it works

```
specs/contracts/openapi.v<N>.yaml   ─┬─► request validation inside the Worker
 (a file per live major)   ├─► types, the route table and a stub for every operation
                           ├─► sign-in and the rate limit, applied by the router
                           ├─► response validation on every call the features make
                           └─► generated fuzz requests (schemathesis)

specs/contracts/asyncapi.v<N>.yaml  ─┬─► every message and event validated as a CloudEvent
 (messages, events)        └─► a typed stub per message, a typed function per event

specs/contracts/datacontract.v<N>.yaml ─┬─► per major: the bucket, its prefixes and how long each is kept
 (events as data)             ├─► a daily compaction to Parquet, typed by the contract
                              └─► a test of what landed, raw and in Parquet

specs/features/*.feature ──► cucumber, strict, against the built Worker
   (the behaviour)           in workerd, with its real bindings
```

| You bring | The template has | The agent writes |
| --- | --- | --- |
| `specs/contracts/openapi.v<N>.yaml`, `specs/features/` | The Worker, router, validation, harness, CI, Wrangler config | `src/operations/`, `steps/`, `src/domain/`, `src/store/`, `migrations/` |
| `specs/contracts/asyncapi.v<N>.yaml`, if it has messages or events | The queue, the outbox, the events queue | `src/consumers/`, and `outbox(event)` in a batch |
| `specs/contracts/datacontract.v<N>.yaml`: owner, retention, sensitivity | The bucket, delivery, the daily Parquet compaction, the data test | |
| Who owns it: `domain` and `team`, in `owner.json` | Vars of the Worker, and every log line | |

## See it working

The Beer Catalogue API is built on this template. `examples/beer-catalogue/`
keeps what each step adds to it:

| Step | What it is | `task ci` |
| --- | --- | --- |
| The template | This repository, ready to use | Red - no spec yet |
| [`spec/`](examples/beer-catalogue/spec) | A complete spec: contracts, features, SLOs and its README | Red - not implemented yet |
| [`implementation/`](examples/beer-catalogue/implementation) | That spec, delivered with `/implement-api` | Green |

`task example -- beer-catalogue spec` (or `implementation`) makes either step,
the template with it laid over, as a repository of its own to run and read.

> **CI on `main` is red on purpose.** There is no spec to build yet, so
> `task ci` fails until you add one. Changes to the template itself are
> proved by a separate check, `template`, which makes every step of the
> example over them and runs its gates.

## Everyday tasks

Every command is a task. `task` lists them all; these are the ones you
start with. Only `task dev` keeps its terminal; the tasks that need the stack,
such as `task features` and `task ci`, start and stop a stack of their own.

| Task | What it does |
| --- | --- |
| `task ci` | Every check, in order. The definition of done; what CI runs |
| `task check` | The fast checks for the stage you have reached; `task hooks:install` runs it before every push |
| `task dev` | Your API in workerd, kept running; prints its URL and a token |
| `task http` | Send requests to the mock, the local stack or a deployed API |
| `task mock` | Serve a mock of the contract - no implementation needed |
| `task scaffold` | Write what follows from the spec: a stub per operation, a pending step per sentence |
| `task features` | Run the scenarios against the built Worker |
| `task queue:send`, `task events:tail`, `task data:query` | Send a message, follow published events, query the events in R2 |
| `task resources` | List what the stack is made of, by kind - local, or `ENV=cloudflare` |
| `task db:query`, `task logs` | Query the database; read what the Worker logged |
| `task deploy` | Put the stack on Cloudflare (opt-in) |

## Where things are

```
specs/                  contracts/, features/, slos/: a starter of each ← you write
src/operations/         one file per operation               ← written from the spec
src/consumers/          one file per message received        ← written from the spec
src/domain/, src/store/ your rules and data access           ← written from the spec
steps/                  glue for your feature sentences      ← written from the spec
migrations/             your database's schema, as SQL       ← written from the spec
src/lib/, src/worker.ts router, validation, D1, queue, outbox, alerts: the template's
wrangler.jsonc          the stack: the Worker and what it is bound to
owner.json              who owns it                          ← you say
local/                  runs the stack in workerd; the queue, event and data tasks
docs/                   one guide per reader; runbook.md for alerts
messages/, http/        examples of every message; requests to explore by hand
rules/, .spectral.yaml  contract standards: shared, and this API's ← you add
.claude/skills/         write-spec, implement-api, and Cloudflare's own skills (skills.json)
scripts/, tools/        the generators and checks
AGENTS.md               instructions for coding agents
CONTRIBUTING.md         how the API is changed: spec first, then implementation
skeleton.lock, components.json  what the template is, and its optional parts
examples/               the worked example, step by step; task adopt deletes it
```

## Guides

| Guide | Read it when |
| --- | --- |
| [The spec](docs/spec.md) | Writing or changing the contract and feature files; standards; versioning; the mock |
| [Testing](docs/testing.md) | A check fails, or you want to run or explore the API locally |
| [Deploying](docs/deploying.md) | Putting an API on Cloudflare; sign-in, CORS and CI deployment |
| [Runbook](docs/runbook.md) | An alert has fired |
<!-- component:data:start -->
| [Events as data](docs/data.md) | The events are kept in R2: their data contract and querying them |
<!-- component:data:end -->

Changing an API built on this, or the template itself:
[CONTRIBUTING.md](CONTRIBUTING.md). Reporting a vulnerability:
[SECURITY.md](SECURITY.md). Change the copyright line in `LICENSE` if the
code is not MIT or not yours to license that way.
