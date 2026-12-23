// The W3C trace context of what is being handled: one trace id from the
// request or message that started the work, through every log line, to
// every event the work publishes. https://www.w3.org/TR/trace-context/
import { AsyncLocalStorage } from "node:async_hooks";

// version-traceid-parentid-flags, lower case hex. A later version may add
// fields after the flags; the first four are read the same way.
const FORMAT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/;
// A Worker handles many requests at once in one isolate, so the trace in
// force belongs to the request being handled, not to the module.
const store = new AsyncLocalStorage<{ traceparent: string }>();
let outside: string | undefined;

const hex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

function next(incoming?: string): string {
  const [, version, trace, parent, flags, more] = FORMAT.exec(incoming?.trim() ?? "") ?? [];
  const valid = version !== undefined && version !== "ff" && !(version === "00" && more) && !/^0+$/.test(trace!) && !/^0+$/.test(parent!);
  return `00-${valid ? trace : hex(16)}-${hex(8)}-${valid ? flags : "01"}`;
}

/**
 * Handle one request or message in a trace of its own. An incoming
 * `traceparent` that is valid carries its trace on, with a span of this API's
 * own; anything else starts a new trace. Everything `work` does, however
 * long it waits, logs and publishes in that trace.
 */
export function withTrace<T>(incoming: string | undefined | null, work: () => T): T {
  return store.run({ traceparent: next(incoming ?? undefined) }, work);
}

/**
 * Start a trace where there is no request to scope it to - a script, a test.
 * Inside withTrace it replaces that work's trace. Returns the traceparent now in force.
 */
export function continueTrace(incoming?: string): string {
  const scope = store.getStore();
  const current = next(incoming);
  if (scope) scope.traceparent = current;
  else outside = current;
  return current;
}

/** The traceparent in force, starting a trace if nothing has. */
export const traceparent = (): string => store.getStore()?.traceparent ?? outside ?? continueTrace();

/** Its trace id - what a log line carries, and what to search the logs for. */
export const traceId = (): string => traceparent().split("-")[1]!;
