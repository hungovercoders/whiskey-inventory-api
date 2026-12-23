import { randomUUID } from "node:crypto";
import { detailsOf } from "../domain/whiskey.ts";
import { json, type Result } from "../lib/problem.ts";
import type { Context } from "../lib/router.ts";
import { putNewWhiskey } from "../store/whiskeys.ts";
import { answering } from "./shared.ts";

/**
 * Add a whiskey to the inventory - POST /v0/whiskeys
 */
export async function create_whiskey_v0(context: Context<"create_whiskey_v0">): Promise<Result> {
  const whiskey = await answering(() => putNewWhiskey(randomUUID(), detailsOf(context.body), new Date().toISOString()));
  return json(201, whiskey, { location: `/v0/whiskeys/${whiskey.id}` });
}
