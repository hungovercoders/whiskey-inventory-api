// The API's database: D1, the binding DB of the Worker (wrangler.jsonc), with
// the schema in migrations/. Locally it is the same binding in workerd, so
// there is no second definition to keep in step.
//
//   const beer = await db().prepare("select * from beers where id = ?").bind(id).first<BeerRow>();
//   await db().batch([write, another]);   // atomic: every statement happens, or none does
import { env } from "cloudflare:workers";

/** The database. A function, not a value: a binding is only there while something is being handled. */
export const db = (): D1Database => env.DB;
