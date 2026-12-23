# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
**Security → Report a vulnerability** on this repository (GitHub's private
vulnerability reporting). Say what you found, how to reproduce it, and what
an attacker could do with it.

You will get a reply once it has been read, and you are credited for the fix
unless you ask not to be.

<!-- template-only:start - removed by `task adopt` when a repository becomes an API -->
## What is covered

The template's skeleton on `main`: the router and contract validation, the
local stack, the gates and generators, the CI workflows and the Wrangler config.
Only the latest `main` is supported; there are no maintained older versions.
An API built from the template is its owner's responsibility.
<!-- template-only:end -->

## What the skeleton does about security

So you know what to rely on, and what to check when reporting:

- **Authentication** is declared in the contract and enforced by the
  router, which verifies each bearer token's signature, issuer, audience and
  expiry before an operation runs; `task deploy` refuses a secured operation
  without a token issuer. See [Authentication](docs/deploying.md#authentication).
- **Every request is validated** against the contract before any operation
  runs: its path, query and body. A house rule makes every request body
  refuse unknown fields at its top level; nested objects and query
  parameters are as open as the contract leaves them.
- **Deployment from CI uses one stored secret**: Cloudflare has no keyless
  sign-in from GitHub Actions, so the deploy job holds an API token. Scope
  it to the one account and to what a deploy does, and nothing else in
  `task ci` is given it. See [Deploy](docs/deploying.md#deploy).
- **Vulnerable dependencies** get a pull request from Dependabot
  (`.github/dependabot.yml`): the npm packages and GitHub Actions, one per
  ecosystem, held to every gate. Turn on Dependabot alerts and security
  updates under Settings → Code security; version updates stay Renovate's.
- **The runtime is pinned**: workerd comes with `wrangler` at the version
  and checksum in `package-lock.json`, installed with `npm ci`.
- **Local callers are signed with a local key.** The local stack verifies
  tokens exactly as a deployed one does, against a key made on this machine
  (`.local/jwt.json`, never committed), so `local/token.mjs` can mint callers
  for tests. Deployed, the keys are your identity provider's.
- **The local admin endpoint is local.** It reaches behind the API - the
  database, the queue, the bucket - and exists only in `local/stack.mjs`,
  listening on this machine. It is not part of the Worker.

The API is deployed without authentication unless the contract asks for it.
