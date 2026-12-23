// The contracts at runtime - every live major, merged by `task generate`, each
// operation marked with the version of the contract it is from. One module,
// three consumers:
//   - the Worker's router matches every request to an operation and validates it
//   - the cucumber world matches each call it makes to the operation it is of
//   - local/responses.ts validates every response the scenarios receive
// Workers do not allow code to be made at runtime, which is how a JSON Schema
// validator is usually compiled: the validators are compiled by `task generate`
// (src/generated/validators.js), from the same schemas, with the same Ajv.
import document from "../generated/openapi.json" with { type: "json" };
import { validators } from "../generated/validators.js";

type Schema = Record<string, unknown>;
type Parameter = { name: string; in: string; required?: boolean; schema?: Schema };
type Media = { schema?: Schema };
type Response = { content?: Record<string, Media> };
type SecurityRequirement = Record<string, string[]>;
type OperationObject = {
  operationId?: string;
  security?: SecurityRequirement[];
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content?: Record<string, Media> };
  responses?: Record<string, Response>;
  "x-api-version"?: string;
  "x-rate-limit"?: RateLimit;
};

/** A major's `x-rate-limit`: how often a caller may call each of its operations; the router answers 429 beyond. */
export type RateLimit = { requests: number; period_seconds: number };

export type Operation = {
  operationId: string;
  method: string;
  path: string;
  parameters: Parameter[];
  requestBody?: { required: boolean; schema?: Schema };
  responses: Record<string, Response>;
  /** The contract's `security` requires a caller: the router only lets a request with a valid token through. */
  secured: boolean;
  /** The scopes a caller's token must carry, from the contract's `security`: every one of any one requirement. */
  scopes: string[][];
  /** The version of the contract this operation is from (info.version of its specs/contracts/openapi.v<N>.yaml). */
  version: string;
  /** Its major's rate limit, if the contract has one. */
  rateLimit?: RateLimit;
};

/** OpenAPI: an operation's own `security` replaces the document's; an empty requirement ({}) allows anonymous calls. */
function requiresCaller(requirements: SecurityRequirement[] | undefined): boolean {
  return requirements !== undefined && requirements.length > 0 && requirements.every((requirement) => Object.keys(requirement).length > 0);
}

export type Violation = { in: "path" | "query" | "body"; pointer: string; message: string };

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

const contract = document as { info?: { version?: string }; paths?: Record<string, Record<string, unknown>>; security?: SecurityRequirement[] };

export const operations: Operation[] = Object.entries(contract.paths ?? {}).flatMap(([path, item]) =>
  METHODS.filter((method) => item[method]).map((method) => {
    const op = item[method] as OperationObject;
    const body = op.requestBody;
    const security = op.security ?? contract.security;
    return {
      operationId: op.operationId ?? `${method} ${path}`,
      method: method.toUpperCase(),
      path,
      parameters: [...((item.parameters as Parameter[]) ?? []), ...(op.parameters ?? [])],
      requestBody: body && { required: body.required === true, schema: body.content?.["application/json"]?.schema },
      responses: op.responses ?? {},
      secured: requiresCaller(security),
      scopes: (security ?? []).map((requirement) => Object.values(requirement).flat()),
      version: op["x-api-version"] ?? contract.info?.version ?? "0.0.0",
      ...(op["x-rate-limit"] ? { rateLimit: op["x-rate-limit"] } : {}),
    };
  }),
);

/** Match a concrete request to an operation. Literal segments win over {parameters}. */
export function matchRoute(method: string, path: string): { operation: Operation; pathParameters: Record<string, string> } | undefined {
  const segments = path.split("/");
  const candidates = operations
    .filter((op) => op.method === method.toUpperCase())
    .sort((a, b) => (a.path.match(/\{/g)?.length ?? 0) - (b.path.match(/\{/g)?.length ?? 0));
  for (const operation of candidates) {
    const template = operation.path.split("/");
    if (template.length !== segments.length) continue;
    const pathParameters: Record<string, string> = {};
    const matches = template.every((part, i) => {
      const segment = segments[i]!;
      const name = /^\{(.+)\}$/.exec(part)?.[1];
      if (!name) return part === segment;
      if (segment === "") return false;
      try {
        pathParameters[name] = decodeURIComponent(segment);
      } catch {
        return false;
      }
      return true;
    });
    if (matches) return { operation, pathParameters };
  }
  return undefined;
}

/** The methods the contract has for a path, whatever its parameters are - what a browser's preflight asks about. */
export function methodsFor(path: string): string[] {
  return METHODS.map((method) => method.toUpperCase()).filter((method) => matchRoute(method, path) !== undefined);
}

type ErrorObject = { instancePath: string; message?: string };

function violations(where: Violation["in"], errors: ErrorObject[] | null | undefined): Violation[] {
  return (errors ?? []).map((e) => ({ in: where, pointer: e.instancePath, message: e.message ?? "is invalid" }));
}

export type RequestInput = {
  pathParameters: Record<string, string | undefined>;
  queryParameters: Record<string, string | undefined>;
  /** The parsed JSON body, or undefined when the request carried none. */
  body: unknown;
};

export type ValidRequest = { path: Record<string, unknown>; query: Record<string, unknown>; body: unknown };

// Bodies are validated as sent; path and query values arrive as strings, so
// those are coerced to the types the contract declares, and a parameter the
// caller left out takes the default the contract gives it.
export function validateRequest(operation: Operation, input: RequestInput): { ok: true; request: ValidRequest } | { ok: false; violations: Violation[] } {
  const found: Violation[] = [];
  const path = { ...input.pathParameters };
  const query = { ...input.queryParameters };

  for (const [where, value] of [["path", path], ["query", query]] as const) {
    const validate = validators[`${operation.operationId}:${where}`];
    if (validate && !validate(value)) found.push(...violations(where, validate.errors));
  }

  const body = operation.requestBody;
  if (body) {
    if (input.body === undefined) {
      if (body.required) found.push({ in: "body", pointer: "", message: "a JSON request body is required" });
    } else {
      const validate = validators[`${operation.operationId}:body`];
      if (validate && !validate(input.body)) found.push(...violations("body", validate.errors));
    }
  }

  return found.length > 0 ? { ok: false, violations: found } : { ok: true, request: { path, query, body: input.body } };
}
