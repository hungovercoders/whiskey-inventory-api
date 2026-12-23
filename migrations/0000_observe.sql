-- The template's own, for holding the API to its SLOs (src/lib/metrics.ts, src/lib/alerts.ts).
-- request_metrics: what the router records of every request, a row for each
-- minute, operation and duration bucket - how many there were and how many
-- were answered with a server error. Kept for a day.
-- alerts: which alerts are firing now, so each is told once when it starts
-- and once when it stops.
create table request_metrics (
  minute text not null,
  operation_id text not null,
  bucket_ms integer not null,
  requests integer not null,
  server_errors integer not null,
  primary key (minute, operation_id, bucket_ms)
);

create table alerts (
  name text primary key,
  since text not null,
  detail text not null
);
