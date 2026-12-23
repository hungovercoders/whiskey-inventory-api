// The event validators, as code: a Worker may not make code at runtime, so
// what holds a message or an event to the AsyncAPI contract is compiled by
// `task generate`, as the router's request validators are (scripts/validators.ts).
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { compile } from "../../scripts/validators.ts";
import { eventSchemas, type EventValidators } from "../../src/lib/cloudevents-schemas.ts";

type Schema = Record<string, unknown>;
type AsyncDocument = Parameters<typeof eventSchemas>[0];

const eventKeys = (document: AsyncDocument): Map<string, Schema> => {
  const { send, receive } = eventSchemas(document);
  return new Map<string, Schema>([...[...send].map(([type, schema]) => [`send:${type}`, schema] as const), ...[...receive].map(([type, schema]) => [`receive:${type}`, schema] as const)]);
};

/** src/generated/event-validators.js: a validator for every event the AsyncAPI contract says is published or accepted. */
export function eventValidatorsModule(document: AsyncDocument): string {
  const { code, names } = compile({}, eventKeys(document), "events");
  return [
    "// Generated from specs/contracts/asyncapi.v<N>.yaml by `task generate` (Ajv standalone) - do not edit.",
    code,
    "export const eventValidators = {",
    ...[...names].map(([key, name]) => `  ${JSON.stringify(key)}: ${name},`),
    "};",
    "",
  ].join("\n");
}

/** The same validators, compiled now: for Node, where a test holds events to a contract of its own. */
export function compileEventValidators(document: AsyncDocument): EventValidators {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  (addFormats as unknown as (ajv: Ajv2020) => void)(ajv);
  return Object.fromEntries([...eventKeys(document)].map(([key, schema]) => [key, ajv.compile(schema)])) as EventValidators;
}
