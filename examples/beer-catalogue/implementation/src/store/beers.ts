// Beers in D1: one row each, in the table migrations/0001_beers.sql makes.
//   - names are unique because the database says so: name_key is unique, so
//     of two requests that take a name at once, one is refused
//   - a page of the catalogue, or of one style, is one indexed read in name order
//   - a change that depends on what was read (a rename, a retirement) only
//     happens if the beer is still at the version that was read; otherwise it
//     is read again and retried, so overlapping changes never lose one another
//   - a rating is one statement that adds to the counts, so every one counts
// What happened is published from the same batch as the change: each write
// below carries an outbox statement, so an event exists if and only if the
// write did.
import { nameKey, orderKey, type BeerChanges, type StoredBeer } from "../domain/beer.ts";
import type { PageEnd } from "../domain/cursor.ts";
import { beer_created_v1, beer_rated_v1, beer_retired_v1, beer_updated_v1 } from "../generated/events.ts";
import { db } from "../lib/d1.ts";
import { outbox } from "../lib/outbox.ts";

export class NameTaken extends Error {}
export class BeerNotFound extends Error {}

/** What was read has changed since: read again and retry. */
class Stale extends Error {}

type Row = StoredBeer & { name_key: string; order_key: string; version: number };

function fromRow({ name_key, order_key, version, ...beer }: Row): StoredBeer {
  return beer;
}

/** Re-run `work` when it finds the data changed underneath it. */
async function retrying<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Stale) || attempt === 4) throw error;
    }
  }
}

/** Run a write; the database refusing a second beer of the same name is NameTaken. */
async function naming<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: beers.name_key")) throw new NameTaken();
    throw error;
  }
}

async function readRow(id: string): Promise<Row | undefined> {
  return (await db().prepare("select * from beers where id = ?").bind(id).first<Row>()) ?? undefined;
}

export async function putNewBeer(beer: StoredBeer): Promise<void> {
  const insert = db()
    .prepare("insert into beers (id, name, name_key, order_key, style, abv, rating_count, rating_total, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(beer.id, beer.name, nameKey(beer.name), orderKey(beer.name), beer.style, beer.abv, beer.rating_count, beer.rating_total, beer.created_at, beer.updated_at);
  // A name that is taken fails the insert, and the batch with it: no beer, no event.
  await naming(() => db().batch([insert, outbox(beer_created_v1({ beer_id: beer.id, name: beer.name, style: beer.style, abv: beer.abv }, beer.id))]));
}

export async function readBeer(id: string): Promise<StoredBeer | undefined> {
  const row = await readRow(id);
  return row && fromRow(row);
}

/**
 * One page of the catalogue, or of one style, in name order. `next` is where
 * the page ended when there are more beers after it.
 */
export async function readPage(style: string | undefined, limit: number, after?: PageEnd): Promise<{ beers: StoredBeer[]; next?: PageEnd }> {
  const where = [style === undefined ? undefined : "style = ?", after === undefined ? undefined : "(order_key, id) > (?, ?)"].filter(Boolean);
  const params = [...(style === undefined ? [] : [style]), ...(after === undefined ? [] : [after.order, after.id])];
  // Ask for one more than the page: its presence is how we know there is a next page.
  const { results } = await db()
    .prepare(`select * from beers ${where.length > 0 ? `where ${where.join(" and ")}` : ""} order by order_key, id limit ?`)
    .bind(...params, limit + 1)
    .all<Row>();
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  return { beers: rows.map(fromRow), ...(results.length > limit && last ? { next: { order: last.order_key, id: last.id } } : {}) };
}

export function applyChanges(id: string, changes: BeerChanges, updated_at: string): Promise<StoredBeer> {
  return retrying(async () => {
    const current = await readRow(id);
    if (!current) throw new BeerNotFound();
    const next = { name: changes.name ?? current.name, style: changes.style ?? current.style, abv: changes.abv ?? current.abv };
    const update = db()
      .prepare("update beers set name = ?, name_key = ?, order_key = ?, style = ?, abv = ?, updated_at = ?, version = version + 1 where id = ? and version = ? returning *")
      .bind(next.name, nameKey(next.name), orderKey(next.name), next.style, next.abv, updated_at, id, current.version);
    // The event says what the beer now is, so it is only written if the beer was still as it was read.
    const [updated] = await naming(() => db().batch<Row>([update, outbox(beer_updated_v1({ beer_id: id, ...next }, id), { ifChanged: true })]));
    // Changed or retired since it was read: read again, and report what is true now.
    const row = updated?.results[0];
    if (!row) throw new Stale();
    return fromRow(row);
  });
}

export function deleteBeer(id: string): Promise<void> {
  return retrying(async () => {
    const current = await readRow(id);
    if (!current) throw new BeerNotFound();
    const remove = db().prepare("delete from beers where id = ? and version = ?").bind(id, current.version);
    const [removed] = await db().batch([remove, outbox(beer_retired_v1({ beer_id: id, name: current.name }, id), { ifChanged: true })]);
    if (removed?.meta.changes === 0) throw new Stale();
  });
}

export async function addRating(id: string, score: number, updated_at: string): Promise<StoredBeer> {
  // Added to the counts where they are, never read and written back, so
  // ratings that arrive together all count. A rating does not move the
  // version: it changes nothing a rename or a retirement was planned against.
  const rate = db().prepare("update beers set rating_count = rating_count + 1, rating_total = rating_total + ?, updated_at = ? where id = ? returning *").bind(score, updated_at, id);
  const [rated] = await db().batch<Row>([rate, outbox(beer_rated_v1({ beer_id: id, score }, id), { ifChanged: true })]);
  const row = rated?.results[0];
  if (!row) throw new BeerNotFound();
  return fromRow(row);
}
