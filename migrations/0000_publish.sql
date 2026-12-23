-- The template's own, for the events the API publishes (src/lib/outbox.ts).
-- outbox: every event an operation wrote, in the order it was written. The
-- forwarder (src/lib/forwarder.ts) puts each on the events queue and marks it
-- published; one a queue will never take is set aside, with why. Published
-- events are kept for a while as the record of what was sent (task events:tail).
create table outbox (
  seq integer primary key autoincrement,
  id text not null unique,
  type text not null,
  event text not null,
  written_at text not null,
  published_at text,
  set_aside_at text,
  reason text,
  attempts integer not null default 0,
  last_error text
);

create index outbox_waiting on outbox (seq) where published_at is null and set_aside_at is null;
create index outbox_published on outbox (published_at) where published_at is not null;

-- One forwarder at a time, so events leave in the order they were written.
create table forwarder_lease (
  id integer primary key check (id = 1),
  holder text not null,
  until integer not null
);
