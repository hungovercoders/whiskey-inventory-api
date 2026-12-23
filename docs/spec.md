# The spec

> **For** whoever writes or changes the contract and feature files. **When** before and during the spec phase, and whenever the API has to change.

## Writing and changing the spec

**Writing it.** The `write-spec` skill (`.claude/skills/write-spec`) helps
you get from requirements to a spec. You own the requirements: it asks what
the API is for, who uses it and what the rules are, proposes the conventional
parts, and writes only what you have confirmed. It writes the features first,
then a contract that carries exactly that behaviour, runs the spec gates, and
has you try the result on the mock before you approve it. It stops there;
`/implement-api` builds it.

### Writing it by hand

`/write-spec` is the quick way. To do it yourself:

- `specs/contracts/`, `features/` and `slos/` start with an inert starter of each part, saying what to write; leave one you do not need.
- Replace the starter `specs/contracts/openapi.v0.yaml` with your contract: paths under
  `/v0`, `operationId`s ending `_v0`, errors using its `Problem` schema.
- Replace `specs/features/example.feature`, each scenario tagged `@operation:<operationId>`.
- Rules for this API alone go in `.spectral.yaml` ([Contract standards](#contract-standards)).
- `task spec:check` says when the spec is complete enough to build from;
  `task spec:lint` that it meets the standards.
- `task mock` and `ENV=mock task http` let you and your consumers call the
  contract before anything is built ([Try the contract before it is built](#try-the-contract-before-it-is-built)).

### Changing it

A published contract has consumers, so every change is
versioned. Each contract is a file per live major - `specs/contracts/openapi.v1.yaml`,
`specs/contracts/openapi.v2.yaml` - whose `info.version` is a semantic version of that
major, and `task spec:compat` - a gate in `task ci` - holds each file to what
changed since that same major was last published:

| The change | Examples | What it needs |
| --- | --- | --- |
| Breaking - an existing consumer can fail | Removing or renaming an operation, property or enum value; a new required request property; a tighter limit | A **new major file** beside the old one (while the API is `0.x`, a new minor) |
| Additive - existing consumers are unaffected | A new operation, a new optional request property, a new response property | A new **minor** |
| Clarifying - the API behaves the same | Descriptions, examples | A new **patch** |

The gate compares each major with the last published one: on a branch, the
default branch; on the default branch, the previous commit. It prints every
contract change, grouped by whether it breaks consumers (using
[oasdiff](https://github.com/oasdiff/oasdiff)), and refuses a breaking change
to a published major. So a breaking contract change cannot be merged by accident.

A rule can also change while the contract's shape stays the same - the same
field, a different answer - and no contract diff can see that. So the gate
also lists every existing scenario that was changed or removed, as "Existing
behaviour changed", against the majors whose operations it is tagged with. It
demands at least a new minor for those and says plainly that, if consumers can
observe the difference, the change is breaking and belongs in a new major.
That call is a person's; the gate makes sure it is made in the open.

```sh
task spec:compat                         # against the default branch / previous commit
SPEC_BASELINE=v1.4.0 task spec:compat    # against any tag, branch or commit
```

### Majors side by side

Consumers of a major do not move the day the next one ships, so one stack
serves every live major at once, over the same data. Whatever two majors
would share a name in carries the major, and `spec:check` holds each file to it:

| In `specs/contracts/openapi.v2.yaml` | Is |
| --- | --- |
| `info.version` | `2.x.x` - the major the file name says |
| Every path | under `/v2` - `/v2/beers/{beer_id}` |
| Every `operationId` | ending `_v2` - `create_beer_v2`, so `src/operations/create_beer_v2.ts` and `@operation:create_beer_v2` |

Its schemas are types of their own, in `src/generated/api.v2.d.ts`. Every
response carries an `api-version` header with the version of the contract
that served it, and the request log records it as `api_version`, so you can
see who still calls the old major. Prefer not to break at all: add the new
thing beside the old and mark the old `deprecated: true`.

**Retiring a major** takes two published changes: mark every operation in its
file `deprecated: true`, then, once the logs show it is no longer called,
delete the file. `spec:compat` refuses to delete one that was not published
deprecated. Events, and the data kept from them, are versioned the same way.

## Contract standards

`task spec:lint` runs [Spectral](https://github.com/stoplightio/spectral)
over `specs/contracts/openapi.v<N>.yaml`. It is a gate in `task ci`, so a contract that
breaks a rule cannot be implemented green.

**House rules** (`rules/house.yaml`) ship with the template and apply to every
API, on top of Spectral's built-in OpenAPI rules:

| Rule | Standard |
| --- | --- |
| Naming | Property names, path and query parameters, `operationId`s, path segments and string enum values are **lower snake_case** (`created_at`, `beer_id`, `create_beer`, `/beer_styles`) |
| Schema names | PascalCase - they become TypeScript type names |
| Operations | Every operation has an `operationId` and a `summary`, and documents a `400` |
| Errors | Every 4xx/5xx response is `application/problem+json` |
| Request bodies | Object bodies set `additionalProperties: false` |

**Your rules** go in `.spectral.yaml`, which extends the house rules. Add what
is specific to your API or organisation - versioning, security schemes,
documentation requirements - using any
[Spectral rule](https://docs.stoplight.io/docs/spectral/d3482ff0ccae9-rules).
It may make an inherited rule stricter, never weaker: the lint tasks refuse a
ruleset that drops the house rules, switches or softens one they hold, or
exempts paths with `overrides` (`scripts/rulesets.ts`).

```yaml
extends: ["./rules/house.yaml"]

rules:
  property-description-required:
    description: Every property is described.
    severity: error
    given: "$..properties[*]"
    then:
      field: description
      function: truthy
```

Treat `rules/house.yaml` as part of the skeleton: change a house standard in
the template, once, not in one API.

<!-- component:asyncapi:start -->
## Messages and events: the AsyncAPI contract

An API that takes work from a queue, or publishes what happened, has a second
contract: `specs/contracts/asyncapi.v<N>.yaml`, an [AsyncAPI](https://www.asyncapi.com) 3.1
document per live major, versioned apart from the HTTP one. A `receive`
operation is a message the API accepts; a `send` operation is an event it
publishes; the stack does what every live major says. An API with neither has
no such file, and every task below then has nothing to do.

It is held to the same standards as the OpenAPI contract, with AsyncAPI's own
tools (`tools/asyncapi/`):

| Task | What it holds |
| --- | --- |
| `task asyncapi:check` | Each document is valid, of the major its name says, with versioned names, and every operation has a scenario tagged `@operation:<name>` - the same tag as for HTTP, so a name is unique across both contracts |
| `task asyncapi:lint` | The house rules in `rules/asyncapi.yaml` (lower snake_case names, a summary, a payload schema); this API's own go in `.spectral.asyncapi.yaml`, which extends it |
| `task asyncapi:compat` | What changed since each major was last published, and that its own `info.version` says so; a breaking change to a published major is refused, as for HTTP |
| `task asyncapi:examples:check` | `messages/<message>.json`, an example of every message, matches the contract; `task asyncapi:examples` writes them. They are what a sender or consumer builds against before the API exists |

`task generate` also writes `src/generated/messages.d.ts` (a type for every
payload, by Modelina) and `src/generated/async-operations.ts`.

**Every message is a CloudEvent** 1.0 in structured JSON mode. The envelope
is the skeleton's (`tools/asyncapi/cloudevent.yaml`); a message extends it
and adds only what is its own, the `type` it fixes and the shape of `data`:

```yaml
payload:
  allOf:
    - $ref: '../../tools/asyncapi/cloudevent.yaml#/CloudEvent'
    - type: object
      required: [data]
      properties:
        type: { type: string, const: com.example.beer_catalogue.beer.created.v1 }
        data: { type: object, required: [beer_id], properties: { beer_id: { type: string } } }
```

A `type` is `com.<org>.<api>.<thing>.<happened>.v<major>`: lower case, what
happened in the past tense, the event's own major last. Its message and the
operations that carry it end with the same major - `beer_created_v1`,
`publish_beer_created_v1` - so its next version can sit beside it. `asyncapi:check` holds
every message to the envelope and to a `type` of its own; `asyncapi:lint`
holds the `type` to that form and the message to
`contentType: application/cloudevents+json`. At runtime
`src/lib/cloudevents.ts` sets `id`, `source`, `time` and the trace on what is
published, and refuses what is received unless it is a CloudEvent the
contract says the API accepts. A change to the envelope itself counts as a
breaking change to the contract.

**Changing an event that is already published.** A change consumers would
notice is a new `type`, ending `.v2` (`beer_created_v2`), published alongside
`.v1` for as long as they need. Adding a message is not breaking. To stop
publishing `.v1`, leave it out of the next major's file, publish the old file
with `info.x-deprecated: true`, and delete it once no one subscribes.

**What counts as breaking.** AsyncAPI's diff compares the two documents path
by path, so it cannot tell a message the API sends from one it receives. The
rules are the cautious ones for both: a property removed, retyped or made
required is breaking, as is a constraint added to a schema already published,
a removed operation or message, a changed channel address, and deleting the
contract while it still has operations; a property or message added, and
words reworded, are not.
A change the rules cannot place is listed and treated as breaking until a
person has looked. So the gate never passes a breaking change, and now and
then asks for a major version where a minor one would have done.
<!-- component:asyncapi:end -->
<!-- component:publish:start -->
**What a subscriber is promised.** An event is published if and only if the
change it describes was made: both are one write. It is delivered **at least
once**, and events about one thing **may arrive out of order** - so a
subscriber tells a repeat by the event's `id` and orders by its `time`. Say
so in the contract's `info.description`.

**How a subscriber reads one.** Events go to a Cloudflare Queue, and a queue
has one consumer: the stack's own, `<name>-events`, and a queue of its own
for each further subscriber, named in `subscribers.json`. The message is the
CloudEvent itself, as JSON, with no envelope around it: a subscriber's Worker
reads `message.body.id`, `.type` and `.data`; one outside Cloudflare pulls
the same body over HTTP.
<!-- component:publish:end -->
<!-- component:data:start -->
**The events as data.** Kept in R2, the events have a third contract,
`specs/contracts/datacontract.v<N>.yaml`: see [Events as data](data.md).
<!-- component:data:end -->

## Try the contract before it is built

In the spec phase there is nothing to run yet, but a contract is easier to
judge by calling it than by reading it. `task mock` starts
[Prism](https://github.com/stoplightio/prism), which serves
`specs/contracts/openapi.v<N>.yaml` as a mock API:

```sh
task mock                       # http://127.0.0.1:4010 (MOCK_PORT), answers from the contract's examples
task mock -- --dynamic          # generate varied data from the schemas instead

curl http://127.0.0.1:4010/v0/things
curl -X POST http://127.0.0.1:4010/v0/things -H 'content-type: application/json' -d '{}'
curl http://127.0.0.1:4010/v0/things/123 -H 'Prefer: code=404'   # ask for a documented response
```

It validates each request against the contract and answers with a documented
response, so a consumer can build against it while the API is being
implemented. It is a mock: it holds no data and knows none of the behaviour
in the feature files - something you create is not there when you list. Prism
is not a gate; the task fetches the version pinned in `Taskfile.yml`.

## Rate limits and service levels

How often a caller may call is part of each `openapi.v<N>.yaml`: `x-rate-limit: {requests, period_seconds}` at its root, with a period of 10 or 60 seconds - what Cloudflare's rate limiting counts over.
The router counts it for each caller of each of that major's operations and answers `429` beyond it, which every operation documents (`spec:check`); `this.flood()` lets a scenario prove it.

How well the API must serve is in `specs/slos/<name>.yaml`, one [OpenSLO](https://github.com/OpenSLO/OpenSLO) v1 SLO each, measured from what the router records of every request (`metricSource` of `type: Cloudflare`, `namespace: Worker/Api`):
**availability**, a `ratioMetric` of `5xx` over `Count`, and **latency**, a `thresholdMetric` of `Latency` at a percentile with `op: lte` and `value` in milliseconds - for the whole API, or for one operation named by `metadata.labels.operation`.
The Worker holds itself to them every five minutes and says when one is not kept (`src/lib/alerts.ts`, [runbook](runbook.md)); without them the template's own stand. `task slo:check` runs `oslo validate` and refuses an SLO the template cannot measure, or an operation the contract does not have.

## Conventions the template assumes

- Request and response bodies are JSON.
- Errors are RFC 9457 `application/problem+json` (`Problem` in the contract).
- One D1 database, its schema in `migrations/` as SQL files applied in name
  order: to the local database each time the stack starts, and to a deployed
  one before the Worker that needs them.
