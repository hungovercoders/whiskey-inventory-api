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
<!-- component:consume:removed -->
<!-- component:publish:removed -->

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

<!-- component:consume:removed -->

<!-- component:publish:removed -->

<!-- component:data:removed -->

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
