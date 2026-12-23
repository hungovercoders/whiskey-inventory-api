# migrations

The database's schema, as SQL files applied in name order: to the local
database each time the stack starts, and to the deployed one by `task deploy`
before the Worker that needs them. Add `0001_<what>.sql`, `0002_...`; never
edit one that has been deployed - add the next. Files starting `0000_` are the
template's own tables.
