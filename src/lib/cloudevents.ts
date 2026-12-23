// Every message this API receives and every event it publishes is a
// CloudEvent 1.0 in structured JSON mode, as specs/contracts/asyncapi.v<N>.yaml describes it.
// The envelope is the skeleton's: an operation supplies what happened, to
// what, and the data; this sets the rest, and holds both directions to the
// contract so nothing leaves or enters that the contract does not describe.
// A Worker may not make code at runtime, so the validators are compiled by
// `task generate` (src/generated/event-validators.js), as the router's are.
import generated from "../generated/asyncapi.json" with { type: "json" };
import { eventValidators } from "../generated/event-validators.js";
import { type Document, eventSchemas, type EventValidators } from "./cloudevents-schemas.ts";
import { continueTrace, traceparent } from "./trace.ts";

export type CloudEvent<Type extends string = string, Data = unknown> = {
  specversion: "1.0";
  id: string;
  source: string;
  type: Type;
  time: string;
  subject?: string;
  datacontenttype?: string;
  dataschema?: string;
  traceparent?: string;
  data: Data;
};

export type EventViolation = { pointer: string; message: string };

/** A message that is not a CloudEvent this API's contract describes. It can never succeed, so it is not retried. */
export class InvalidEvent extends Error {
  constructor(
    readonly reason: string,
    readonly violations: EventViolation[] = [],
  ) {
    super(violations.length > 0 ? `${reason}: ${violations.map((v) => `${v.pointer || "/"} ${v.message}`).join("; ")}` : reason);
    this.name = "InvalidEvent";
  }
}

/** The events of one contract, held to it by `validators`. `events` below is this API's; a test makes its own. */
export function eventsOf(document: Document, validators: EventValidators, source = () => process.env.EVENT_SOURCE ?? "/local") {
  const known = eventSchemas(document);
  const schemas = { send: new Map([...known.send.keys()].map((type) => [type, `send:${type}`])), receive: new Map([...known.receive.keys()].map((type) => [type, `receive:${type}`])) };
  const violationsOf = (key: string, event: unknown): EventViolation[] => {
    const validate = validators[key];
    if (!validate) return [{ pointer: "", message: `has no validator (${key}); run task generate` }];
    return validate(event) ? [] : (validate.errors ?? []).map((error) => ({ pointer: error.instancePath, message: error.message ?? "is invalid" }));
  };

  return {
    /** The types this API publishes and the types it accepts. */
    publishes: [...schemas.send.keys()],
    accepts: [...schemas.receive.keys()],

    /**
     * An event to publish: `type`, `data` and what it happened to are yours;
     * id, source, time and the trace are set here. Throws if the result is not
     * what the contract says an event of that type is - in the operation,
     * where a scenario sees it, not after the write.
     */
    create<Event extends CloudEvent>(type: Event["type"], data: Event["data"], subject?: string): Event {
      const schema = schemas.send.get(type);
      if (!schema) throw new Error(`"${type}" is not an event specs/contracts/asyncapi.v<N>.yaml says this API publishes; an event is added to the contract, as a send operation, before it is published`);
      const event = {
        specversion: "1.0",
        id: crypto.randomUUID(),
        source: source(),
        type,
        time: new Date().toISOString(),
        ...(subject === undefined ? {} : { subject }),
        datacontenttype: "application/json",
        traceparent: traceparent(),
        data,
      } as Event;
      const violations = violationsOf(schema, event);
      if (violations.length > 0) throw new Error(`the ${type} event does not match specs/contracts/asyncapi.v<N>.yaml: ${violations.map((v) => `${v.pointer || "/"} ${v.message}`).join("; ")}`);
      return event;
    },

    /**
     * What is wrong with something that was published: nothing, for an event
     * the contract says this API publishes and that matches it. For whoever
     * reads the bus - the scenarios hold every event they see to this.
     */
    wrongWith(event: unknown): string[] {
      const type = (event as { type?: unknown } | null)?.type;
      if (typeof type !== "string") return ["it is not a CloudEvent: it has no type"];
      const schema = schemas.send.get(type);
      if (!schema) return [`"${type}" is not an event specs/contracts/asyncapi.v<N>.yaml says this API publishes`];
      return violationsOf(schema, event).map((violation) => `${violation.pointer || "/"} ${violation.message}`);
    },

    /**
     * A message received: the CloudEvent it is, held to the contract for its
     * type. Throws InvalidEvent for anything else, before any of your code
     * runs. The trace the message carries becomes the one in force, so what
     * handling it logs and publishes belongs to the same trace.
     */
    parse(message: string | unknown): CloudEvent {
      let event: unknown = message;
      if (typeof message === "string") {
        try {
          event = JSON.parse(message);
        } catch {
          throw new InvalidEvent("the message is not JSON");
        }
      }
      const type = (event as { type?: unknown } | null)?.type;
      if (typeof type !== "string") throw new InvalidEvent("the message is not a CloudEvent: it has no type");
      const schema = schemas.receive.get(type);
      if (!schema) throw new InvalidEvent(`"${type}" is not a message this API's contract says it accepts`);
      const violations = violationsOf(schema, event);
      if (violations.length > 0) throw new InvalidEvent(`the ${type} message does not match the contract`, violations);
      continueTrace((event as CloudEvent).traceparent);
      return event as CloudEvent;
    },
  };
}

/** This API's events, from specs/contracts/asyncapi.v<N>.yaml. */
export const events = eventsOf(generated as unknown as Document, eventValidators);
