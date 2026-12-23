// Where a page of the inventory ended: the name key of its last whiskey. The
// next page is the whiskeys after it in name order.

/** A name is at most 100 characters and its key at most six bytes for each, so no cursor this API issues is longer. */
const MAX_BYTES = 600;

/** The opaque next_cursor handed to clients. */
export function encodeCursor(nameKey: string): string {
  return Buffer.from(nameKey, "utf8").toString("base64url");
}

/** The name key a cursor carries; undefined unless the cursor is one encodeCursor could have produced. */
export function decodeCursor(cursor: string): string | undefined {
  try {
    const bytes = Buffer.from(cursor, "base64url");
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return undefined;
    const nameKey = bytes.toString("utf8");
    return encodeCursor(nameKey) === cursor ? nameKey : undefined;
  } catch {
    return undefined;
  }
}
