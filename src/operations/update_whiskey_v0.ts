import { json, type Result } from "../lib/problem.ts";
import type { Context } from "../lib/router.ts";
import { applyChanges } from "../store/whiskeys.ts";
import { answering } from "./shared.ts";

/**
 * Change a whiskey's details - PATCH /v0/whiskeys/{whiskey_id}
 */
export async function update_whiskey_v0(context: Context<"update_whiskey_v0">): Promise<Result> {
  const whiskey = await answering(() => applyChanges(context.path.whiskey_id, context.body, new Date().toISOString()));
  return json(200, whiskey);
}
