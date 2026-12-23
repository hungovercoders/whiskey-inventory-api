# Changelog

Every change merged into the template's default branch, newest first. Written by
`task changelog:generate` from the history; `task changelog:check` keeps it current.

## 2026-11-28

### Features

- SLO alerts, the guides, the skills and the worked example
- task deploy and destroy, and the GitHub workflows
- the data component - published events kept in R2 and compacted to Parquet
- the consume and publish components, on Cloudflare Queues and D1
- the asyncapi component - the AsyncAPI contract, its gates and CloudEvents
- what holds the template in place - skeleton lock, components, owner, resources
- the Worker skeleton, its D1 store and the local stack that proves it
- the spec and its gates, carried over from template-aws-api
- the foundations - pinned tools, every command a task, and the agent instructions

### Fixes

- subscribers.json is the owner's, not a file of the publish component
- the generated validators load the same under Node, Wrangler and the unit tests
