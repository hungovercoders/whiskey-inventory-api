import { decodeCursor, encodeCursor } from "../domain/cursor.ts";
import { HttpProblem, json, type Result } from "../lib/problem.ts";
import type { Context } from "../lib/router.ts";
import { readPage } from "../store/whiskeys.ts";

/**
 * List the whiskeys in the inventory - GET /v0/whiskeys
 */
export async function list_whiskeys_v0(context: Context<"list_whiskeys_v0">): Promise<Result> {
  const { cursor, limit } = context.query;
  const after = cursor === undefined ? undefined : decodeCursor(cursor);
  if (cursor !== undefined && after === undefined) {
    throw new HttpProblem(400, "Bad Request", "The cursor is not one this inventory issued.");
  }
  const { whiskeys, next } = await readPage(limit!, after);
  return json(200, { items: whiskeys, next_cursor: next === undefined ? null : encodeCursor(next) });
}
