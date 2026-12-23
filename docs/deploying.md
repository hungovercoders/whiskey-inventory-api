# Deploying

> **For** whoever puts an API on Cloudflare. **When** the first deploy, and when wiring up sign-in, CORS or CI deployment.

## Deploy

A stack is one Worker and what its Wrangler config binds it to: a D1
database, and whatever a component adds - queues, a bucket, a schedule. The
config that deploys is the one that runs locally: `wrangler.jsonc`, the
skeleton's, with the stack's name and what the contracts decide written in
by `scripts/wrangler-config.ts`. Operations the contract secures need a
valid token ([Authentication](#authentication)); the rest are open.

Deploying is **opt-in**. Nothing in `task ci` touches Cloudflare, and the
template works end to end without an account. `task deploy` has been proved
as far as a dry run and Wrangler's own validation of the config; it has not
yet been exercised against every Cloudflare plan, so read its first run.

### Owner

Cloudflare has no tags to put on a Worker and what it is bound to, so a
stack says whose it is where a person looks: as vars on the Worker's
settings page, and in the `Resource` of every line it logs. `domain` and
`team` are yours to say, once, in `owner.json`; commit it. `repo` is read
from the git remote, and a stack whose name ends `-dev`, `-test`, `-staging`
or `-prod` also carries that as its `environment`.

Nothing runs - locally or deployed - while `domain` or `team` is empty.
`task owner NAME=my-api` shows what a stack would carry, and
`task resources` lists what it is made of (`ENV=cloudflare NAME=my-api` for a
deployed one).

### From your machine

With Cloudflare credentials - `npx wrangler login`, or `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID` in your shell:

```sh
task deploy NAME=my-api -- --dry-run     # say what would be run, and run nothing
task deploy NAME=my-api
task destroy NAME=my-api
```

`task deploy` (`scripts/deploy.ts`) does, in order:

1. Writes the stack's config to `.local/deploy/<NAME>/wrangler.json`.
2. Creates what the Worker is bound to, where the account lacks it: the
   database `<NAME>`, the stack's own queues (`<NAME>-messages`, its
   `-dlq`, `<NAME>-events`), and the bucket the data contract names, with a
   lifecycle rule for how long each prefix is kept.
3. Applies `migrations/` to the database.
4. Deploys the Worker; Wrangler prints its URL.

It refuses when `owner.json` is empty, when `subscribers.json` names a queue
the account does not have, and when the contract secures an operation and
no token issuer is set.

A deployment's settings are the vars `wrangler.jsonc` has, given in the
environment under their own names:

| Variable | What it is |
| --- | --- |
| `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_JWKS_URL` | Whose tokens are accepted ([Authentication](#authentication)) |
| `CORS_ALLOWED_ORIGINS` | Origins whose browsers may call the API ([CORS](#cors)) |
| `LOG_LEVEL` | `debug`, `info` (the default), `warn` or `error` |
| `CPU_MS_LIMIT` | The CPU a request may use ([Cost](#cost)) |
| `DATA_SERVER` | Which of the data contract's servers this stack is; `production` unless said |

`task destroy` removes the Worker, the stack's own queues and its database.
A bucket of events kept as data is left: remove it by hand, if at all.

The Worker is served on its `workers.dev` address. For a domain of your
own, add a custom domain to the Worker in the dashboard; the template does
not manage DNS.

### Deploy from CI

The `deploy` job in `.github/workflows/ci.yml` deploys `main` after `task ci`
passes. It is skipped until you set it up:

1. **Make a token.** Cloudflare has no keyless sign-in from GitHub Actions,
   so the job holds an API token: make one for this account alone with
   Workers Scripts Edit, D1 Edit, Queues Edit, Workers R2 Storage Edit and
   Account Settings Read, and nothing else. Add it as the repository
   **secret** `CLOUDFLARE_API_TOKEN`.
2. **Set the variables** (Settings → Secrets and variables → Actions →
   Variables). None is a secret.

   | Variable | What it is |
   | --- | --- |
   | `CLOUDFLARE_ACCOUNT_ID` | The account. Setting this is what switches the job on. |
   | `STACK_NAME` | The stack's name: `NAME` |
   | `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_JWKS_URL` | Only when the contract secures operations |
   | `CORS_ALLOWED_ORIGINS`, `DATA_SERVER` | Optional, as above |

3. **Push to `main`.** When `task ci` is green the job runs
   `task deploy NAME=$STACK_NAME`.

To switch it off again, delete the `CLOUDFLARE_ACCOUNT_ID` variable. The job
deploys; it does not run the features against the deployed API. They reset
data through the local stack's admin endpoint, which a real stack does not have.

### Authentication

Who may call an operation is part of the contract, and the contract is the
only place you say it:

```yaml
security:                 # for every operation, or per operation
  - bearer_auth: []
components:
  securitySchemes:
    bearer_auth:
      type: http
      scheme: bearer
      bearerFormat: JWT
```

From that one declaration:

| Where | What happens |
| --- | --- |
| The Worker | The router (`src/lib/auth.ts`) verifies the bearer token on exactly the secured operations - signature, issuer, audience, expiry - and answers 401 itself; your operation never sees an unauthenticated request. |
| Your code | A secured operation always has `context.caller` (`subject` and the token's `claims`). |
| Local stack and CI | The same verification, against a key made on your machine (`.local/jwt.json`). In step definitions, set `this.caller = "<subject>"`; by hand, `node local/token.mjs <subject>` prints a token. |
| `spec:check` | A secured operation must use an HTTP bearer scheme and document 401. |

Deploying a contract with secured operations needs to know who issues the
tokens - any OIDC provider (Auth0, Entra ID, Clerk, Cloudflare Access):

```sh
JWT_ISSUER=https://issuer.example.com/ JWT_AUDIENCE=my-client-id task deploy NAME=my-api
```

The keys are found through the issuer's OpenID configuration, or at
`JWT_JWKS_URL` when it is set. `JWT_AUDIENCE` may be several, separated by
commas: a token for any of them is accepted. `task deploy` refuses a secured
contract without an issuer, so one that asks for authentication can never be
deployed open - and a stack with no issuer answers 401 to every secured call.

401 is a problem response like every other error, with a `www-authenticate`
header. What a caller is *allowed* to do (roles, ownership) is your business
logic: decide it in the operation from `context.caller` and answer 403 with a
problem. The local test caller proves your routes and rules, not your
identity provider's configuration.

<!-- component:consume:start -->
## Messages

The stack makes a queue, `<name>-messages`, and its dead-letter queue,
`<name>-messages-dlq`; the Worker consumes both. A sender needs the queue's
name: a Worker in the same account binds to it as a producer, and anything
else publishes over HTTP with a token that has Queues Edit. How long a batch
waits, how often a failed message is offered again and after how long are the
consumer's settings in `wrangler.jsonc`: 3 deliveries, 30 seconds apart.
<!-- component:consume:end -->

<!-- component:publish:start -->
## Events

The stack makes its own events queue, `<name>-events`, and the forwarder
sends every published event to it. A queue has one consumer, so each
subscriber has a queue of its own, in this account: its owner creates it,
and you name it in `subscribers.json`. Published events are kept in the
database for 7 days as the record of what was sent (`EVENT_LOG_DAYS`).
<!-- component:publish:end -->

## Logging and alerts

- **Logging.** Every line is an OpenTelemetry log record (`src/lib/log.ts`):
  `Timestamp`, `SeverityText`, `Body`, `TraceId` and `SpanId` (the caller's
  trace, when it sent a W3C `traceparent` header), the `Resource` that wrote
  it, and `Attributes`. The router writes one per request - `request_id`,
  `method`, `path`, `operation_id`, `status`, `duration_ms` - and logs any
  unexpected error with the same `request_id`. Operations get the same
  logger as `context.log`. Workers Logs keeps them;
  `ENV=cloudflare NAME=my-api task logs` follows them.
- **Alerts.** Every five minutes the Worker checks itself against its SLOs
  ([runbook](runbook.md)). To be told, give it somewhere to say so - a
  webhook that takes a JSON body with `text`, as Slack's do:

  ```sh
  npx wrangler secret put ALERT_WEBHOOK_URL --name my-api
  ```

### CORS

Off by default. To let browsers on other origins call the API, deploy with
`CORS_ALLOWED_ORIGINS=https://app.example.com` (several, separated by
commas). The router answers the preflight requests itself.

### Cost

Cloudflare has no budget for one Worker, so the template limits what a
request may cost instead: `CPU_MS_LIMIT`, 10000 ms of CPU by default, after
which a runaway request is cut off. The free plan refuses a limit: deploy
there with `CPU_MS_LIMIT=0`. For what the account spends, set Cloudflare's
usage notifications by hand, in the dashboard under Notifications.

## Limiting requests

Without a limit a caller can make the API do, and cost, as much as the
account allows. The limit is the contract's, where callers read it:
`x-rate-limit` in each `specs/contracts/openapi.v<N>.yaml` ([rate limits](spec.md#rate-limits-and-service-levels)).
A deploy makes it a rate limiting binding for that major; over it the API
answers 429. It is counted for each caller of each operation, and
Cloudflare counts it per location, so it is a guard, not an exact quota.
