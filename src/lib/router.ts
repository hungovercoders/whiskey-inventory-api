// Routes requests to operations by operationId, and holds every request to
// the contract before an operation sees it: the route, who may call it, how
// often, and the shape of what was sent.
import type { operations } from "../generated/api.d.ts";
import { type Caller, callerOf, NotSignedIn, scopesOf } from "./auth.ts";
import { matchRoute, methodsFor, type Operation, validateRequest } from "./contract.ts";
import { createLogger, type Logger } from "./log.ts";
import { record } from "./metrics.ts";
import { HttpProblem, problem, type Result } from "./problem.ts";
import { withTrace } from "./trace.ts";

export type { Caller } from "./auth.ts";

type OperationId = keyof operations;
type Parameters<K extends OperationId, W extends "path" | "query"> = operations[K] extends { parameters: { [P in W]?: infer V } }
  ? NonNullable<V>
  : Record<string, never>;
type Body<K extends OperationId> = operations[K] extends { requestBody?: { content: { "application/json": infer B } } } ? B : undefined;

/** A request that has already passed contract validation. */
export type Context<K extends OperationId> = {
  path: Parameters<K, "path">;
  query: Parameters<K, "query">;
  body: Body<K>;
  request: Request;
  /** The Worker's bindings and vars (wrangler.jsonc). */
  env: Env;
  /** `ctx.waitUntil(promise)` lets work finish after the response is sent. */
  ctx: ExecutionContext;
  /** Always present for operations the contract secures; undefined otherwise. */
  caller: Caller | undefined;
  /** Writes structured lines that carry this request's id and operation. */
  log: Logger;
};

export type Routes = { [K in OperationId]?: (context: Context<K>) => Promise<Result> };

/** Browsers of these origins may call the API: CORS_ALLOWED_ORIGINS, separated by commas. Empty means no CORS. */
function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("origin");
  const allowed = ((env as { CORS_ALLOWED_ORIGINS?: string }).CORS_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  if (!origin || !(allowed.includes(origin) || allowed.includes("*"))) return {};
  return { "access-control-allow-origin": allowed.includes("*") ? "*" : origin, vary: "origin" };
}

export function createFetch(routes: Routes): ExportedHandlerFetchHandler<Env> {
  const handlers = routes as Record<string, ((context: Context<never>) => Promise<Result>) | undefined>;
  // Every request is logged once, with the same fields, whatever handled it.
  return (request, env, ctx) =>
    // The caller's trace carries on through this request's logs and anything it publishes.
    withTrace(request.headers.get("traceparent"), async () => {
      const started = Date.now();
      const url = new URL(request.url);
      const match = matchRoute(request.method, url.pathname);
      const log = createLogger({
        request_id: request.headers.get("cf-ray") ?? crypto.randomUUID(),
        method: request.method,
        path: match?.operation.path,
        operation_id: match?.operation.operationId,
      });
      const cors = corsHeaders(request, env);
      let result: Result;
      if (request.method === "OPTIONS" && !match && request.headers.has("access-control-request-method")) {
        result = preflight(url, cors);
      } else {
        result = await respond(request, url, env, ctx, match, log);
      }
      // Every answer from an operation says which version of which contract produced it.
      const apiVersion = match?.operation.version;
      const duration = Date.now() - started;
      log.info("request", { status: result.status, duration_ms: duration, api_version: apiVersion });
      // What the SLOs are measured from: only requests the contract has an operation for.
      if (match) record(match.operation.operationId, result.status, duration);
      const headers = new Headers(result.headers);
      if (apiVersion !== undefined && !headers.has("api-version")) headers.set("api-version", apiVersion);
      for (const [name, value] of Object.entries(cors)) headers.set(name, value);
      return new Response(result.body, { status: result.status, headers });
    });

  function preflight(url: URL, cors: Record<string, string>): Result {
    const methods = methodsFor(url.pathname);
    if (methods.length === 0 || Object.keys(cors).length === 0) return problem(404, "Not Found");
    return new Response(null, {
      status: 204,
      headers: { "access-control-allow-methods": methods.join(", "), "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "86400" },
    });
  }

  async function respond(
    request: Request,
    url: URL,
    env: Env,
    ctx: ExecutionContext,
    match: { operation: Operation; pathParameters: Record<string, string> } | undefined,
    log: Logger,
  ): Promise<Result> {
    if (!match) return problem(404, "Not Found", `No operation in the contract for ${request.method} ${url.pathname}.`);
    const { operation } = match;

    const handle = handlers[operation.operationId];
    if (!handle) return problem(501, "Not Implemented", `${operation.operationId} is in the contract but has no handler; run task generate.`);

    // Who is calling: only a request with a valid token reaches an operation the contract secures.
    let caller: Caller | undefined;
    if (operation.secured) {
      try {
        caller = await callerOf(request, env as never);
      } catch (error) {
        if (!(error instanceof NotSignedIn)) throw error;
        log.info("not signed in", { reason: error.message });
        return problem(401, "Unauthorized", undefined, {}, { "www-authenticate": "Bearer" });
      }
      const held = scopesOf(caller);
      if (!operation.scopes.some((needed) => needed.every((scope) => held.includes(scope)))) {
        return problem(403, "Forbidden", "The caller's token does not carry the scopes this operation needs.");
      }
    }

    // How often: the contract's x-rate-limit, counted for each caller of each operation.
    if (operation.rateLimit) {
      const limiter = (env as unknown as Record<string, RateLimit | undefined>)[`RATE_LIMIT_V${operation.version.split(".")[0]}`];
      const who = caller?.subject ?? request.headers.get("cf-connecting-ip") ?? "anonymous";
      if (limiter && !(await limiter.limit({ key: `${operation.operationId}:${who}` })).success) {
        return problem(429, "Too Many Requests", undefined, {}, { "retry-after": String(operation.rateLimit.period_seconds) });
      }
    }

    let body: unknown;
    try {
      const text = await request.text();
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      return problem(400, "Bad Request", "The request body is not valid JSON.");
    }

    // A parameter sent more than once arrives as its values joined by commas.
    const queryParameters: Record<string, string> = {};
    for (const [name, value] of url.searchParams) queryParameters[name] = name in queryParameters ? `${queryParameters[name]},${value}` : value;

    const checked = validateRequest(operation, { pathParameters: match.pathParameters, queryParameters, body });
    if (!checked.ok) {
      return problem(400, "Bad Request", "The request does not satisfy the contract.", { errors: checked.violations });
    }

    try {
      return await handle({ ...checked.request, request, env, ctx, caller, log } as Context<never>);
    } catch (error) {
      if (error instanceof HttpProblem) return problem(error.status, error.title, error.detail);
      log.error("unhandled error", { error });
      return problem(500, "Internal Server Error");
    }
  }
}
