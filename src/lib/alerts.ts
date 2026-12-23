// Holding the API to its SLOs, and saying so when it is not. Every five
// minutes the schedule asks each check whether something is wrong; one that
// starts to be is told once to the alert webhook, with the section of the
// runbook that says what to do, and told again when it stops.
//   ALERT_WEBHOOK_URL  where alerts are sent: a secret of the Worker (docs/deploying.md).
//                      A JSON body with `text`, as Slack and most chat webhooks take.
// Without it an alert is still logged, as an error, and kept in the alerts table.
// The checks here are the API's own, from specs/slos; a component adds its own
// (src/worker.ts). Each alert's name is a heading in docs/runbook.md.
import slos from "../generated/slos.json" with { type: "json" };
import { db } from "./d1.ts";
import { createLogger } from "./log.ts";
import { SLOWER } from "./metrics.ts";

export type Alert = { name: string; detail: string };
export type Check = () => Promise<Alert[]>;

/** An SLO as `task generate` hands it on (scripts/slo.ts). */
export type Slo = { kind: "availability"; target: number } | { kind: "latency"; stat: string; milliseconds: number; operation?: string };

/** How far back a check looks, in minutes: the window an alert is about. */
export const WINDOW = 5;
/** Without an availability SLO, the template's own: no more than 1 request in 100 answered with a server error. */
const AVAILABILITY = 0.99;
/** Fewer requests than this say too little to alert on. */
const ENOUGH = 20;

export type Counts = { operation_id: string; bucket_ms: number; requests: number; server_errors: number };

/** What the SLOs say is wrong with a window's requests. */
export function breaches(given: Slo[], counts: Counts[]): Alert[] {
  const found: Alert[] = [];
  const total = (rows: Counts[], of: (row: Counts) => number) => rows.reduce((sum, row) => sum + of(row), 0);
  const requests = total(counts, (row) => row.requests);
  const target = given.find((slo) => slo.kind === "availability")?.target ?? AVAILABILITY;
  const errors = total(counts, (row) => row.server_errors);
  if (requests >= ENOUGH && errors / requests > 1 - target) {
    found.push({ name: "api-availability", detail: `${errors} of ${requests} requests in the last ${WINDOW} minutes were answered with a server error; the objective allows ${((1 - target) * 100).toFixed(2)}%` });
  }
  for (const slo of given) {
    if (slo.kind !== "latency") continue;
    const rows = slo.operation ? counts.filter((row) => row.operation_id === slo.operation) : counts;
    const all = total(rows, (row) => row.requests);
    const slow = total(rows.filter((row) => row.bucket_ms > slo.milliseconds || row.bucket_ms === SLOWER), (row) => row.requests);
    const allowed = 1 - Number(slo.stat.slice(1)) / 100;
    if (all >= ENOUGH && slow / all > allowed) {
      found.push({
        name: slo.operation ? "operation-latency" : "api-latency",
        detail: `${slow} of ${all} ${slo.operation ? `calls to ${slo.operation}` : "requests"} in the last ${WINDOW} minutes took longer than ${slo.milliseconds} ms; the objective is ${slo.stat} within it`,
      });
    }
  }
  return found;
}

/** The API's own check: its SLOs, against what the router recorded. */
export const sloCheck: Check = async () => {
  const since = new Date(Date.now() - WINDOW * 60_000).toISOString().slice(0, 16);
  const { results } = await db().prepare("select operation_id, bucket_ms, sum(requests) as requests, sum(server_errors) as server_errors from request_metrics where minute >= ? group by operation_id, bucket_ms").bind(since).all<Counts>();
  return breaches(slos as Slo[], results);
};

/** What changed since the last run: alerts that started, and names that stopped. */
export function changes(firing: Alert[], before: string[]): { started: Alert[]; stopped: string[] } {
  const names = new Set(firing.map((alert) => alert.name));
  return { started: firing.filter((alert) => !before.includes(alert.name)), stopped: before.filter((name) => !names.has(name)) };
}

async function tell(text: string): Promise<void> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (!response.ok) throw new Error(`the alert webhook answered ${response.status}`);
}

/** Run every check; tell what started and what stopped; forget measurements a day old. */
export async function watch(checks: Check[]): Promise<void> {
  const log = createLogger({ job: "alerts" });
  const firing = (await Promise.all(checks.map((check) => check()))).flat();
  const before = (await db().prepare("select name from alerts").all<{ name: string }>()).results.map((row) => row.name);
  const { started, stopped } = changes(firing, before);
  const service = process.env.SERVICE_NAME ?? "the API";
  const runbook = (name: string) => (process.env.REPO ? ` Runbook: ${process.env.REPO}/blob/main/docs/runbook.md#${name}` : "");
  for (const alert of started) {
    log.error("alert", { alert: alert.name, state: "firing", detail: alert.detail });
    await tell(`${service}: ${alert.name} - ${alert.detail}.${runbook(alert.name)}`);
    await db().prepare("insert or replace into alerts (name, since, detail) values (?, ?, ?)").bind(alert.name, new Date().toISOString(), alert.detail).run();
  }
  for (const name of stopped) {
    log.info("alert", { alert: name, state: "ok" });
    await tell(`${service}: ${name} is over.`);
    await db().prepare("delete from alerts where name = ?").bind(name).run();
  }
  await db().prepare("delete from request_metrics where minute < ?").bind(new Date(Date.now() - 86_400_000).toISOString().slice(0, 16)).run();
}
