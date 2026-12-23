# Contributing

Every change to this API takes the same route as its first build: **the spec
changes first, then the implementation catches up, and the gates say when it
is done.** That holds for a new feature, a changed rule, a bug fix and a
removal alike. Nothing is changed in the code alone.

## Changing what the API does

1. **Change the spec** - `/write-spec`, or by hand. Update the feature files
   and the contract together, in `specs/`. `task spec:compat` says whether
   the change breaks consumers and holds each major's `info.version` to it; a
   breaking change is a new major's file beside the old - a decision, not an
   accident. See [the spec guide](docs/spec.md#majors-side-by-side).
2. **Catch the implementation up** - `/implement-api`. `task ci` is now red,
   and says exactly where: scenarios that fail, operations that are still
   stubs, steps that are missing or no longer used. See
   [testing](docs/testing.md).
3. **Ship it** when `task ci` is green. See [deploying](docs/deploying.md).

| You want to | The route |
| --- | --- |
| Add an operation or a behaviour | Add scenarios and the contract for it; `task scaffold` writes the stubs; implement them |
| Change a rule | Change the scenarios that state it, and the contract if its shape changes. If consumers can observe the difference it is breaking - a new major, `specs/contracts/openapi.v<N+1>.yaml` beside the old - even when the contract's shape is the same; fix what goes red |
| Fix a bug | A bug is a scenario that is missing or wrong. Write the scenario that fails first, then fix the code |
| Remove something | Leave it out of the next major's file (breaking), mark it `deprecated: true` in the old one, and delete the old major's file once it is not called; delete the code and steps the gates then call unused |
| Rename or reshape data | Change the contract; the generated types make the compiler find every use |
<!-- component:consume:removed -->
<!-- component:publish:removed -->
<!-- component:data:removed -->
| Use a capability the API removed | `task component:add -- <name>` restores it from the template, with what it needs; then the spec first, as for any change |
| Change who owns the API | `domain` and `team` in `owner.json`; the next deploy says so on the Worker and every line it logs. The data contract names its own `team` |
| Update a dependency | Renovate proposes it; `task ci` decides. When it moves a skill source in `skills.json`, run `task skills:fetch` on its branch and push |
| Work with a service the API integrates with | Ask whether a skill for it should be added; with the owner's agreement, `task skills:add`. A skill every API needs is a change to the template instead |

Do not start from the code. A change made there first has no scenario that
proves it and no contract that documents it, and the next person - or agent -
has nothing to check it against.

## What you do not change

The skeleton - the router, the local stack, the gates, CI and the Wrangler config -
is the same for every API built on the template, and `task skeleton:check`
fails if it changes. If the API needs something the skeleton lacks, that is a
change to the skeleton, made deliberately:

```sh
task skeleton:lock      # accept the skeleton as it is now, then commit skeleton.lock
```

The changed lock shows in the diff, so a reviewer sees that the skeleton
moved and asks why. Version pins (`*_VERSION` in `Taskfile.yml`, action
versions in the workflow) are ignored, so dependency updates do not trip it.
If the change would help every API, make it in the template instead.

## What gets documented

Context is hard to manage, so a document exists only where it is necessary:

1. **Prefer something executable.** A gate, a generator, a task's
   description or an alert's detail says it once and cannot go stale.
   Write prose only for what none of those can carry.
2. **Every document names its reader and their moment.** Each guide opens
   with who it is for and when. If you cannot fill that in, do not write it.
3. **One home per fact.** State it once and link to it.

`task docs:check` holds this in place: line budgets (at the top of
`scripts/docs-check.ts`), a reader line on every guide, and links that
resolve. Raising a budget is a decision: first ask what could be cut, or
turned into a gate. The README's API section is generated from the contract;
only its Notes are written by hand.
