-- The template's own, for the messages the API receives (src/lib/consumer.ts).
-- message_claims: one row for each message being handled or already handled,
-- so a message delivered twice takes effect once.
-- dead_letters: every message that was put aside, and why - one that can
-- never succeed, or one the queue gave up offering.
create table message_claims (
  key text primary key,
  state text not null,
  holder text,
  lease_until integer,
  expires_at integer not null
);

create index message_claims_by_expiry on message_claims (expires_at);

create table dead_letters (
  id integer primary key autoincrement,
  at text not null,
  reason text,
  attempts integer not null,
  body text not null
);
