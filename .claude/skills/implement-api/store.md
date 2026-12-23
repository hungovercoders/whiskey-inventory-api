# Storing data in D1

Read this before writing `src/store/`. It adds to the workflow in
`SKILL.md`; nothing there changes.

The data is in D1, SQLite behind the Worker's `DB` binding: `db()` from
`src/lib/d1.ts`. Locally it is the same binding in workerd, so what passes
there is what runs deployed.

- **The schema is yours**, as SQL in `migrations/`: `0001_<what>.sql`,
  `0002_...`, applied in name order when the local stack starts and before
  a deploy. Never edit a migration that has been deployed - add the next.
  Files starting `0000_` are the template's own tables: leave them alone.
  Give a table the columns its rules need, and an index for every way it is
  listed; say in a comment what each is for.
- **Statements** - `db().prepare(sql).bind(...values)`, then `.first<Row>()`,
  `.all<Row>()` or `.run()`. Always bind values; never build SQL from what a
  caller sent. `returning *` on an insert, update or delete gives the row
  back in the same statement, so there is nothing to read afterwards.
- **Uniqueness is the database's to keep**: a `unique` column, holding the
  form the values are compared in (a name lower-cased and trimmed). Of two
  requests that take a value at once, one fails with a message containing
  `UNIQUE constraint failed: <table>.<column>` - catch that, and report the
  conflict. Never check first and then insert.
- **Listing** - one indexed `select ... order by ... limit ?`; never read a
  table to filter it in code. To page, ask for one more row than the page
  size: its presence tells you there is a next page. Page by where the last
  one ended, not by offset: `where (order_key, id) > (?, ?) order by
  order_key, id`, with an index on those columns. A cursor should be opaque
  to callers and validated when it comes back (rule 4): check its structure
  and reject, with 400, anything that is not the shape you issue. It does
  not need signing.
- **Atomic changes** - `db().batch([statement, ...])` runs its statements in
  order as one transaction: every one happens, or none does. One that fails
  (a unique column, say) fails the batch. There are no transactions across
  awaits: what must happen together is one batch.
- **Concurrency** - a write that depends on what you read must only happen
  if that is still true. Give the table a `version` column; write with
  `update ... set ..., version = version + 1 where id = ? and version = ?
  returning *`, and when no row comes back, read again and retry, a bounded
  number of times (five is plenty). Never read a row, change it in code and
  write it back without that check. A change that does not depend on a read
  needs none: add to a count where it is, `set count = count + 1`, in one
  statement, so changes that arrive together all count.
- **Results of a batch** - `batch` returns a result for each statement:
  `results[i].results` holds the rows a `returning` gave, `results[i].meta.changes`
  how many rows it changed. `changes() > 0` in the next statement of a batch
  says whether the one before it changed a row.
- **Errors** - let one you do not expect through: the router logs it and
  answers 500, which is the truth.
