// Holds a response to the contract: a documented status, content type and
// body schema for its operation. The scenarios check every response they
// receive with this (steps/world.ts). It runs in Node, beside the Worker, so
// it compiles the schemas as it meets them.
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { Operation } from "../src/lib/contract.ts";

const ajv = new Ajv2020({ allErrors: true, strict: false });
(addFormats as unknown as (ajv: Ajv2020) => void)(ajv);
const compiled = new Map<string, ValidateFunction>();

/** What a response gets wrong against the contract; empty means it conforms. */
export function validateResponse(operation: Operation, status: number, contentType: string | undefined, body: unknown): string[] {
  const response = operation.responses[String(status)] ?? operation.responses.default;
  if (!response) {
    return [`status ${status} is not documented for ${operation.operationId} (documented: ${Object.keys(operation.responses).join(", ") || "none"})`];
  }
  const documented = Object.keys(response.content ?? {});
  if (documented.length === 0) {
    return body === undefined ? [] : [`${operation.operationId} ${status} documents no body but one was returned`];
  }
  const mediaType = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  const media = response.content![mediaType];
  if (!media) {
    return [`${operation.operationId} ${status} returned content-type "${mediaType}" (documented: ${documented.join(", ")})`];
  }
  if (!media.schema) return [];
  const key = `${operation.operationId}:${status}:${mediaType}`;
  let validate = compiled.get(key);
  if (!validate) compiled.set(key, (validate = ajv.compile(media.schema)));
  if (validate(body)) return [];
  return (validate.errors ?? []).map((e) => `${operation.operationId} ${status} body${e.instancePath} ${e.message}`);
}
