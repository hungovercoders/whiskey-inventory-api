// Which events a contract has, and the schema of each: read by the runtime
// (cloudevents.ts) and by the generator that compiles a validator for each
// (tools/asyncapi/event-validators.ts). Nothing generated is imported here,
// so the generator can read it before anything has been generated.
type Schema = Record<string, unknown> & { allOf?: Schema[]; properties?: Record<string, Schema>; const?: unknown };
type Message = { payload?: Schema };
// The contract as `task generate` wrote it: resolved, so every operation holds its messages.
export type Document = { operations?: Record<string, { action?: string; messages?: Message[] }> };

// The `type` a payload fixes with a const, wherever allOf puts it.
function fixedType(schema: Schema | undefined): string | undefined {
  if (!schema) return undefined;
  const own = schema.properties?.type?.const;
  if (typeof own === "string") return own;
  for (const part of schema.allOf ?? []) {
    const found = fixedType(part);
    if (found) return found;
  }
  return undefined;
}

/** What the contract says this API publishes (`send`) and accepts (`receive`): each event's schema, by its type. */
export function eventSchemas(document: Document): { send: Map<string, Schema>; receive: Map<string, Schema> } {
  const schemas = { send: new Map<string, Schema>(), receive: new Map<string, Schema>() };
  for (const operation of Object.values(document.operations ?? {})) {
    const direction = operation.action === "send" ? schemas.send : operation.action === "receive" ? schemas.receive : undefined;
    for (const message of operation.messages ?? []) {
      const type = fixedType(message.payload);
      if (direction && type && message.payload) direction.set(type, message.payload);
    }
  }
  return schemas;
}

/** A compiled validator for each event, keyed "send:<type>" or "receive:<type>". */
export type EventValidators = Record<string, ((value: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null }>;

