import { json, type Result } from "../lib/problem.ts";
import type { Context } from "../lib/router.ts";
import { readWhiskey } from "../store/whiskeys.ts";
import { notFound } from "./shared.ts";

/**
 * Fetch one whiskey - GET /v0/whiskeys/{whiskey_id}
 */
export async function get_whiskey_v0(context: Context<"get_whiskey_v0">): Promise<Result> {
  const whiskey = await readWhiskey(context.path.whiskey_id);
  if (!whiskey) throw notFound();
  return json(200, whiskey);
}
