# Runbook

> **For** whoever is on call for a deployed API. **When** an alert has fired, or you are setting up where alerts go.

## Alerting

Every stack checks itself. The router records each request - its
operation, whether it was answered with a server error, how long it took -
and every five minutes the Worker asks each check whether something is
wrong over the last five (`src/lib/alerts.ts`). An alert is told once when
it starts and once when it stops, with a link to its section below.

| Alert | Fires when | Usually means |
| --- | --- | --- |
| `api-availability` | More than 1 in 100 requests answered with a server error; with an availability SLO, more than 1 - its target | An operation is failing |
| `api-latency` | With a latency SLO for the API: more requests slower than its value than its percentile allows | Callers are waiting |
| `operation-latency` | The same, for the operation a latency SLO names | Callers of that operation are waiting |
<!-- component:consume:start -->
| `dead-letters` | Any message has been put aside | A message could not be handled |
<!-- component:consume:end -->
<!-- component:publish:start -->
| `outbox-age` | An event has waited over five minutes to be published | The forwarder is failing, or a queue is refusing events |
| `events-unpublished` | Any event was set aside as unpublishable | A queue will never take an event, and subscribers have not had it |
<!-- component:publish:end -->

Where alerts go is a secret of the Worker, a webhook that takes a JSON body
with `text`:

```sh
npx wrangler secret put ALERT_WEBHOOK_URL --name my-api
```

Without it an alert is still logged, as an error with `alert` and `state`,
and kept in the `alerts` table while it is firing:
`ENV=cloudflare NAME=my-api task db:query -- "select * from alerts"`.

Fewer than 20 requests in the window say too little to alert on. The SLOs
are the API's own, in `specs/slos` ([the spec](spec.md#rate-limits-and-service-levels)).
Alerts on business outcomes - orders failing, sign-ups dropping - are yours
to add. A Worker that cannot run at all cannot tell you so: pair this with a
health check from outside.

## When an alert fires

Find the alert's name in the notification and go to its entry. Every entry
starts from the same place, the Worker's logs:

```sh
ENV=cloudflare NAME=my-api task logs
```

or Workers Logs in the dashboard, which keeps them and filters by field.
Each line is an OpenTelemetry log record: `SeverityText`, `Body`, `TraceId`,
and `Attributes` with `request_id`, `operation_id`, `status` and `duration_ms`.

**Finding one request.** Filter on its `TraceId` - the trace id of the
caller's `traceparent` header, or the one the Worker started. Every line the
request wrote carries it, and so does every event it published and the line
the forwarder wrote when it sent it.

The tasks below read the deployed stack with `ENV=cloudflare NAME=my-api` and
your Cloudflare credentials; without them they read the local stack.

## api-availability

**Means** requests are being answered 500: an operation threw something it
did not expect, or the database refused it.

1. Filter the logs on `SeverityText = ERROR` and `Body = unhandled error`.
   The `error` attribute has the message and stack, `operation_id` says where.
2. **Usually** a deploy: a migration that did not match the code, or a case
   no scenario covered. Roll back with `npx wrangler rollback --name my-api`.
3. Then fix it spec first: the scenario that fails, then the code.
4. If nothing is logged and callers still see errors, the Worker is being
   cut off - its CPU limit (`CPU_MS_LIMIT`), or memory. The dashboard's
   metrics for the Worker show exceeded limits.

## api-latency

**Means** more requests are slow than the API's latency SLO allows.

1. Which operations: `task db:query -- "select operation_id, bucket_ms, sum(requests) from request_metrics where minute >= strftime('%Y-%m-%dT%H:%M', 'now', '-15 minutes') group by 1, 2 order by 1, 2"`.
2. **Usually** a query that reads more than it returns: a list with no index
   for its order, a filter the database cannot use. D1's dashboard shows
   rows read for each query.
3. Fix the query or add the index, as a new file in `migrations/`.

## operation-latency

**Means** the same, for the one operation its SLO names. Start at step 1 of
[api-latency](#api-latency) with that `operation_id`; the cause is in that
operation's store functions.

<!-- component:consume:start -->
## Messages

A message is offered three times, 30 seconds apart. One that still fails
goes to the dead-letter queue, which the Worker also reads: every message
put aside is kept in the `dead_letters` table, with why.

## dead-letters

**Means** a message was put aside: it did not match the contract, its
consumer rejected it, or it failed every time it was offered.

1. `task dlq:peek` shows each one and its reason. No reason means the queue
   gave up: the consumer's own failures are in the logs, `Body = message`,
   `outcome = failed`.
2. **A sender's mistake** - not JSON, a type the contract does not accept, a
   payload that breaks it: tell the sender. The message is of no use; remove
   it with `task db:query -- "delete from dead_letters where id = <id>"`.
3. **Ours** - a bug, or something the message names that did not exist yet:
   fix it, then `task dlq:redrive` sends every one to the queue again.
4. The alert stops when the table is empty.
<!-- component:consume:end -->

<!-- component:publish:start -->
## Events

An event is written to the outbox with the change it is about, and the
forwarder sends it: once the request is answered, and every minute for
whatever that missed.

## outbox-age

**Means** events are written but not reaching the queues. Nothing is lost:
they wait, in order.

1. `task outbox:list` shows what is waiting and the last error for each.
2. **Usually** a queue is missing or refusing: a subscriber's queue in
   `subscribers.json` was deleted, or the account is at a limit.
3. Fix that; the forwarder's next run, within a minute, sends them.
   `task events:retry` does it now on the local stack.

## events-unpublished

**Means** an event can never be sent - larger than a queue takes, or not
readable - and was set aside so the ones behind it could go.

1. `task events:unpublished` shows each one and why.
2. Fix what made it so: usually an event carrying far more than its contract
   meant it to.
3. `task events:retry` puts them back to be sent. One that can never go is
   removed by hand: `task db:query -- "delete from outbox where id = '<event id>'"`,
   and its subscribers told.
<!-- component:publish:end -->

<!-- component:data:start -->
## Events as data

The compaction to Parquet has no alert of its own. Each run logs one line,
`Body = compacted`, with how many events it wrote and how many it `rejected`;
an event the contract's types cannot hold is logged as `event not compacted`
with its id and why, and is still in the raw JSON. No `compacted` line since
midnight UTC means the run failed: `task data:compact` writes the days again
([Events as data](data.md#reading-the-data)).
<!-- component:data:end -->

## Restore the database

D1 keeps every minute of the last 30 days (Time Travel). To put the stack's
database back as it was, say when:

```sh
npx wrangler d1 time-travel info <stack name>
npx wrangler d1 time-travel restore <stack name> --timestamp=<ISO 8601 time>
```

It replaces what is there now, the outbox and the dead letters included:
events already published stay published, so check `task outbox:list`
afterwards for any that will be sent again.
