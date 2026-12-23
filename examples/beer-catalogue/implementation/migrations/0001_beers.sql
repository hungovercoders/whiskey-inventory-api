-- The catalogue. A beer's name is unique ignoring case and surrounding spaces:
-- name_key is the form names are compared in, and the database holds it unique,
-- so two requests can never both take a name. order_key is its place in name
-- order, ignoring case and accents; the two indexes make a page of the whole
-- catalogue, or of one style, a read of only the beers it returns.
-- version counts a beer's changes: a write planned against one version only
-- happens if the beer is still at it.
create table beers (
  id text primary key,
  name text not null,
  name_key text not null unique,
  order_key text not null,
  style text not null,
  abv real not null,
  rating_count integer not null default 0,
  rating_total integer not null default 0,
  created_at text not null,
  updated_at text not null,
  version integer not null default 1
);

create index beers_in_name_order on beers (order_key, id);
create index beers_of_a_style on beers (style, order_key, id);
