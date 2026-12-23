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

<!-- component:asyncapi:removed -->
<!-- component:publish:removed -->
<!-- component:data:removed -->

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
