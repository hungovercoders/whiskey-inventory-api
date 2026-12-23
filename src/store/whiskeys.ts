// Whiskeys in D1: one row each, in the table migrations/0001_whiskeys.sql makes.
//   - names are unique because the database says so: name_key is unique, so
//     of two requests that take a name at once, one is refused
//   - a page of the inventory is one indexed read in name order
//   - a change only happens if the whiskey is still at the version that was
//     read; otherwise it is read again and retried, so overlapping changes
//     never lose one another
import { changed, nameKey, type Details, type Whiskey, type WhiskeyChanges } from "../domain/whiskey.ts";
import { db } from "../lib/d1.ts";

export class NameTaken extends Error {}
export class WhiskeyNotFound extends Error {}

/** What was read has changed since: read again and retry. */
class Stale extends Error {}

type Row = Whiskey & { name_key: string; version: number };

function fromRow({ name_key, version, ...whiskey }: Row): Whiskey {
  return whiskey;
}

/** Run a write; the database refusing a second whiskey of the same name is NameTaken. */
async function naming<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: whiskeys.name_key")) throw new NameTaken();
    throw error;
  }
}

async function readRow(id: string): Promise<Row | undefined> {
  return (await db().prepare("select * from whiskeys where id = ?").bind(id).first<Row>()) ?? undefined;
}

/** Record a new whiskey, and return it as the inventory now has it. */
export async function putNewWhiskey(id: string, details: Details, now: string): Promise<Whiskey> {
  const row = await naming(() =>
    db()
      .prepare("insert into whiskeys (id, name, name_key, distillery, country, type, age, abv, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *")
      .bind(id, details.name, nameKey(details.name), details.distillery, details.country, details.type, details.age, details.abv, now, now)
      .first<Row>(),
  );
  if (!row) throw new Error(`the insert of whiskey ${id} returned no row`);
  return fromRow(row);
}

export async function readWhiskey(id: string): Promise<Whiskey | undefined> {
  const row = await readRow(id);
  return row && fromRow(row);
}

/**
 * One page of the inventory in name order, from the start or from after the
 * name key the last page ended at. `next` is where this page ended when there
 * are more whiskeys after it.
 */
export async function readPage(limit: number, after?: string): Promise<{ whiskeys: Whiskey[]; next?: string }> {
  // Ask for one more than the page: its presence is how we know there is a next page.
  const statement =
    after === undefined
      ? db().prepare("select * from whiskeys order by name_key limit ?").bind(limit + 1)
      : db().prepare("select * from whiskeys where name_key > ? order by name_key limit ?").bind(after, limit + 1);
  const { results } = await statement.all<Row>();
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  return { whiskeys: rows.map(fromRow), ...(results.length > limit && last ? { next: last.name_key } : {}) };
}

/** Apply changes to a whiskey as it is now, and return it as the inventory then has it. */
export async function applyChanges(id: string, changes: WhiskeyChanges, now: string): Promise<Whiskey> {
  for (let attempt = 0; ; attempt++) {
    try {
      const current = await readRow(id);
      if (!current) throw new WhiskeyNotFound();
      const next = changed(current, changes);
      const updated = await naming(() =>
        db()
          .prepare(
            "update whiskeys set name = ?, name_key = ?, distillery = ?, country = ?, type = ?, age = ?, abv = ?, updated_at = ?, version = version + 1 where id = ? and version = ? returning *",
          )
          .bind(next.name, nameKey(next.name), next.distillery, next.country, next.type, next.age, next.abv, now, id, current.version)
          .first<Row>(),
      );
      // Changed since it was read: read again, and apply the changes to what is true now.
      if (!updated) throw new Stale();
      return fromRow(updated);
    } catch (error) {
      if (!(error instanceof Stale) || attempt === 4) throw error;
    }
  }
}
