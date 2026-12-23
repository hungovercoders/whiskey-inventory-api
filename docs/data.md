# Events as data

> **For** whoever specifies, reads or operates the events an API keeps in R2. **When** writing or changing the data contract, querying the data, or a data gate fails.

Every event the API publishes is also kept in R2, where analysts and other
systems read it long after it was sent. That is a product of its own, with a
promise of its own: `specs/contracts/datacontract.v<N>.yaml`, an
[Open Data Contract Standard](https://bitol-io.github.io/open-data-contract-standard/)
(ODCS) document per live major. It says what the data is, who owns it, how
sensitive each property is, where it is kept, for how long, and how soon after
an event happens it is there to read - and the data is tested against it.

An API whose data contract names no server keeps nothing: the Worker has a
bucket only when the contract says where the data is kept.

## What is kept, and where

The forwarder keeps each event before it sends it (`src/lib/data.ts`): the
whole CloudEvent as one line of JSON, an object for each event, under the
location of every live major whose contract describes its type:

```
s3://<bucket>/<prefix ending /v<N>/>type=<event type>/dt=<date it arrived>/<event id>.json
```

So while `v1` and `v2` are both live, an event both describe lands under
both, and each major's readers read their own. Every major uses the same
bucket; its `id` ends `-v<N>` and its objects are named after the messages,
`beer_created_v1`. A breaking change - a property removed, a type changed -
goes in the next major's file; a major is retired by publishing it with
`status: deprecated`, then deleting it.

An event is named by its `id`, so one that is sent twice is kept once. An
event that cannot be kept is not sent either: it waits in the outbox and is
tried again, so nothing is on a queue and missing from the data.

**Compacted to Parquet, daily.** A little after midnight UTC the Worker's
schedule runs the compaction. For each major and event type it rewrites the
last three days, and today so far, as one Parquet file per day the events
*happened*, under the major's `<server>-parquet` location:

```
s3://<bucket>/<parquet prefix ending /v<N>/>type=<event type>/dt=<day it happened>/events.parquet
```

Each file is typed by the contract - a column per property, `data` a struct -
and holds each event once. Rewriting a day gives the same file, so a run
again is harmless, and an event that arrives late is in the next run. An event
the contract's types cannot hold is left out, logged with its id, and is
still in the raw JSON. The raw JSON is the audit copy, kept for its server's
own retention (7 years unless the contract says otherwise); the Parquet is kept
for the contract's retention. Read the Parquet for any whole day, the raw JSON
for today.

## The contract

`task data:generate` writes what the AsyncAPI contract already decides: a
schema object for every event the API publishes (named after its message,
with the event's `type` as its `physicalName`), and each property's type,
limits and whether it is required. Run it whenever the AsyncAPI contract
changes; it keeps everything a person wrote. The rest is the owner's to say:

| In the contract | What it is | What follows from it |
| --- | --- | --- |
| `team`, `description.purpose` | Who owns the data and what it is for | Required by `data:lint` |
| `classification` on every property | `public`, `internal`, `confidential` or `restricted` | Required by `data:lint` |
| `servers`, the one named `production` | `type: s3`, `location: s3://<bucket>/<prefix>/`, `format: json`, `delimiter: new_line` | The Worker's bucket, and the prefix events are kept under |
| `customProperties`, `retention`, on that server | How long the raw JSON is kept: an ISO 8601 duration in years or days, `P7Y` (the default, which `data:generate` writes) or `P30D`, at least `P7D` | The raw prefix's lifecycle rule |
| `servers`, `production-parquet` | `type: s3`, the same bucket, a prefix of its own, `format: parquet` | Where the compaction writes each day |
| `slaProperties`, `retention` | How long an event is kept in Parquet (`unit: d` or `y`) | The Parquet prefix's lifecycle rule |
| `slaProperties`, `latency` | How soon an event is there to read (`unit: s`, `m`, `h` or `d`) | The promise to the data's readers; an event is kept as it is sent, within the minute |
| `quality` | Rules the data keeps, on an object or a property | Tested against what landed |
| `context` (optional) | How to use the data, for people and for AI | Nothing is required of it |

R2 speaks S3's API, which is what the contract's tools read it through: so a
server is `type: s3` and its location starts `s3://`, though the bucket is
an R2 bucket. A stack that is not production - a test environment - needs a
server of its own in the contract, and is deployed with `DATA_SERVER=<name>`.

## Gates

| Task | What it holds |
| --- | --- |
| `task data:lint` | The contract is valid ODCS (the [Data Contract CLI](https://cli.datacontract.com)) and meets the house rules in `rules/datacontract.yaml`; this API's own go in `.spectral.datacontract.yaml` |
| `task data:check` | Each major is of the ODCS version the template pins (`ODCS_VERSION` in `Taskfile.yml`), describes every published event exactly as the AsyncAPI contract has it, carries its major in its version, `id` and location, and says what the stack reads |
| `task data:compat` | What changed since each major was last published (the CLI's changelog), and that its `version` says so: a breaking change to a published major is refused - it goes in the next major's file |
| `task data:test` | The data keeps the contract: types, required properties, limits and quality rules. Then the Parquet, the same way, with each `id` there once and every column typed as the contract says. In `task acceptance` it runs after the features, on the events the scenarios published, every one of which must have landed - and then runs the compaction, and every one must be in the Parquet. With `ENV=cloudflare` it tests the deployed stack's last `DATA_DAYS` days (2) |

## Reading the data

| Task | What it does |
| --- | --- |
| `task data:query -- "select * from beer_rated_v1"` | Runs SQL through DuckDB over the newest major's data, or the one `DATA_MAJOR=v<N>` names. Each event has a view over its Parquet, named after its schema object, and one over its raw JSON, `<name>_raw`, up to the minute but only for the last 2 days (`DATA_RAW_DAYS` widens it). With no SQL, it opens DuckDB's shell |
| `task data:compact` | Runs the compaction now, as the schedule does, on the stack's bucket: the last `DATA_DAYS` days (3) and today |
| `task data:browse` | The same views in [Harlequin](https://harlequin.sh) |

**The local stack** (`task dev`, the default). Its bucket is inside workerd
and has no address of its own, so these tasks read it through the stack's
admin endpoint, into a private temporary copy that is removed when the task
ends. The data there is the scenarios' own, or yours from trying the API.

**A deployed stack** (`ENV=cloudflare`). The data is read where it is,
through R2's S3 API, never copied. That needs, in your shell:

| Variable | What it is |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | The account the bucket is in |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | An R2 API token for that bucket: Object Read to test and query; Object Read & Write for `task data:compact` |

`data:query` and `data:browse` also need DuckDB's `httpfs` extension, which
it downloads the first time. Give another system its own R2 API token,
Object Read on this bucket, to read the data.

## Deploying

`task deploy` creates the bucket the contract names if the account lacks it,
and a lifecycle rule for each major's two prefixes from the contract's
retentions ([deploying](deploying.md#deploy)). Shortening a retention does
delete data, once the rule next runs.

A deploy never deletes a bucket, and `task destroy` leaves it: the events it
keeps are data, and outlive the stack. Pointing the contract at another
bucket leaves the old one, and its data, where it is.

What goes wrong, and what to do: [the runbook](runbook.md#events-as-data).
