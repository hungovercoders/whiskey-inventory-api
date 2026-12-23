# Running the gates

Part of the `implement-api` skill: read it before `task features` and `task contract:fuzz`, and when a gate that uses the stack fails.

## What the fuzzer sends

Schemathesis generates whatever the contract allows, and a good deal it does
not. Before `task contract:fuzz`, check your code against:

- **Any text a string schema allows** - control characters, emoji, text that
  is all punctuation, very long values up to `maxLength`. Anything that ends
  up in a unique column or a sort order must cope.
- **Numbers at the edges** - the minimum and maximum, `-0`, values with many
  decimal places. SQLite stores a number as an integer or a float: round to
  what the contract promises before you store it.
- **Random values for opaque strings** such as cursors and ids. They must get
  a documented 4xx, never a 500.
- **Every documented status is fair game** - if your code can answer with a
  status the contract does not document for that operation, that is a failure.

## Running the gates

`task` installs what it needs the first time; the tools come from
`mise install`. The local stack needs no Docker, no emulator and no Cloudflare
account: it is workerd, the Workers runtime, at the version `package-lock.json`
pins through `wrangler`. Never upgrade it.

The scenarios and the fuzz run call the built Worker (`dist/`) there, through
the router, with its real bindings. That runtime is not Node, and a unit test
cannot see the difference:

- Web APIs (`fetch`, `Request`, `crypto`) are there, and with `nodejs_compat`
  so are `node:crypto`, `Buffer` and `AsyncLocalStorage` - but no filesystem,
  and a dependency that needs `node:fs`, `node:net` or a native module fails;
- code cannot be made at runtime: no `eval`, no `new Function`. A library
  that compiles validators or templates when it starts will not run;
- a binding (`db()`, `context.env`) exists only while something is being
  handled: never use one at the top of a module;
- decoding malformed base64 throws: parse anything a caller supplies inside
  try/catch. Tell a database error by its message ([store.md](store.md)).

When a task that uses the stack fails it prints what the Worker logged,
errors first: read that before guessing why a request answered 500. Against
`task dev`, `task logs` shows the log and `task db:query -- "<sql>"` what is
stored. Use the Cloudflare skills before deciding the runtime, not your
code, is at fault.

If the local stack cannot run where you are working, `task check`,
`task build`, `task infra:validate` and the cucumber dry run still do. That is not
done: say so in your report, and leave the features and fuzz gates to CI.
