/** What an operation answers with: a Response, made with json(), noContent() or problem(). */
export type Result = Response;

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Result {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function noContent(): Result {
  return new Response(null, { status: 204 });
}

/** An RFC 9457 problem response - the one error shape the API speaks. */
export function problem(status: number, title: string, detail?: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Result {
  return new Response(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}), ...extra }), {
    status,
    headers: { "content-type": "application/problem+json", ...headers },
  });
}

/** Throw from an operation to answer with a problem response. */
export class HttpProblem extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail?: string,
  ) {
    super(detail ?? title);
  }
}
