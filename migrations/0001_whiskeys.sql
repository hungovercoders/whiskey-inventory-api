-- The inventory. A whiskey's name is unique ignoring case and surrounding
-- spaces: name_key is the form names are compared in, and the database holds
-- it unique, so two requests can never both take a name. It is also a
-- whiskey's place in name order, ignoring case, and its unique index makes a
-- page of the inventory a read of only the whiskeys it returns.
-- age is the age statement in whole years; null for a whiskey without one.
-- version counts a whiskey's changes: a write planned against one version
-- only happens if the whiskey is still at it.
create table whiskeys (
  id text primary key,
  name text not null,
  name_key text not null unique,
  distillery text not null,
  country text not null,
  type text not null,
  age integer,
  abv real not null,
  created_at text not null,
  updated_at text not null,
  version integer not null default 1
);
