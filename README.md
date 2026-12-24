<!-- api:start - generated from the contracts in specs/ by `task readme:generate`. Change a contract, not this block. -->
# Whiskey Inventory API

One record of every whiskey: its name, the distillery that made it, the country it comes from, its type, its age statement and its strength. Signed-in staff add whiskeys and keep the details current. Anyone can look a whiskey up or read the whole inventory.

**Versions** [v0](specs/contracts/openapi.v0.yaml) (0.1.0) at `/v0` · [behaviour](specs/features) · [try it](http/contract.http)

## Operations

| Operation | Request | Caller | What it does |
| --- | --- | --- | --- |
| `list_whiskeys_v0` | `GET /v0/whiskeys` | Anyone | List the whiskeys in the inventory |
| `create_whiskey_v0` | `POST /v0/whiskeys` | Signed in | Add a whiskey to the inventory |
| `get_whiskey_v0` | `GET /v0/whiskeys/{whiskey_id}` | Anyone | Fetch one whiskey |
| `update_whiskey_v0` | `PATCH /v0/whiskeys/{whiskey_id}` | Signed in | Change a whiskey's details |

## Working on it

You need [mise](https://mise.jdx.dev). Run `mise trust && mise install` once.
Then `task dev` keeps the API running in workerd, the Workers runtime, in one
terminal, and the tasks below talk to it from another. `task ci` starts a stack
of its own, so it runs beside it ([running it locally](docs/testing.md#the-local-stack)).

| Task | What it does |
| --- | --- |
| `task dev` | Run the API in workerd; prints its URL and a token |
| `task http` | Send it the requests in `http/contract.http` |
| `task mock` | Serve the contract as a mock, with nothing implemented |
| `task ci` | Every gate, in order: the definition of done |

What this API does is decided by its spec. To change it, change the
contract and the feature files ([the spec](docs/spec.md)); the gates then say
when the code has caught up ([testing](docs/testing.md)). See also
[deploying](docs/deploying.md) and the [runbook](docs/runbook.md) for its alerts.

Built on [template-cloudflare-api](https://github.com/hungovercoders/template-cloudflare-api), a BDD and contract driven template
for Cloudflare Workers APIs: the skeleton is the same for every API, and only the
spec and the behaviour behind it are this API's own.
<!-- api:end -->

## See it working

Staff add a whiskey, change it and fetch it; a duplicate name and a caller who
is not signed in are refused; the list is checked against the contract. Recorded
with [apic](https://github.com/hungovercoders/apic) against `task dev`.

![The Whiskey Inventory API called with apic: a whiskey is added, changed, fetched and listed](docs/assets/whiskey-inventory-api.gif)

## Notes

Anything the contract cannot say - why this API exists, who owns it, where it
is deployed - goes below. `task readme:generate` never changes this part.

### For AI agents

`.mcp.json` registers the MCP server of [apic](https://github.com/hungovercoders/apic)
(`apic mcp --dir http --env local`), so an agent started in this repository
can list, describe and run the requests in `http/` as tools. It needs `apic`
on the `PATH`. For the local stack, put the URL `task dev` prints and a token
from `node local/token.mjs <name>` under `local` in
`http/http-client.private.env.json`, which git ignores:

```json
{ "local": { "base_url": "http://127.0.0.1:<port>", "token": "<token>" } }
```
