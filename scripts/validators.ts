// The request validators, as code. A JSON Schema validator is normally
// compiled when a process starts, by making a function from a string - which
// the Workers runtime forbids. So Ajv compiles them here, once, into a module
// the Worker imports: the same schemas, the same Ajv and the same messages as
// compiling at runtime would give.
//   "<operationId>:path", ":query"  coerce the strings a URL carries to the
//                                   contract's types, and fill in its defaults
//   "<operationId>:body"            the JSON body, as sent
import { Ajv2020 } from "ajv/dist/2020.js";
import standaloneCode from "ajv/dist/standalone/index.js";
import addFormats from "ajv-formats";

type Schema = Record<string, unknown>;
type Parameter = { name: string; in: string; required?: boolean; schema?: Schema };
type OperationObject = { operationId?: string; parameters?: Parameter[]; requestBody?: { content?: Record<string, { schema?: Schema }> } };
type Document = { paths?: Record<string, Record<string, unknown>> };

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

function parameterSchema(parameters: Parameter[], where: "path" | "query"): Schema {
  const params = parameters.filter((p) => p.in === where);
  return {
    type: "object",
    properties: Object.fromEntries(params.map((p) => [p.name, p.schema ?? {}])),
    required: params.filter((p) => p.required || where === "path").map((p) => p.name),
  };
}

/**
 * Ajv writes CommonJS requires even into an ES module; a Worker and Node both
 * need imports. What an import of a CommonJS module is differs between what
 * loads it - Node, Wrangler's bundler, the unit tests' - so each is unwrapped
 * to the module's own exports, whichever way it arrived.
 */
function withImports(code: string, prefix: string): string {
  const imports = new Map<string, string>();
  const body = code.replace(/require\("([^"]+)"\)/g, (_, path: string) => {
    if (!imports.has(path)) imports.set(path, `${prefix}_import${imports.size}`);
    return imports.get(path)!;
  });
  if (imports.size === 0) return body;
  const unwrap = `const ${prefix}_exports = (ns) => (ns.default && ns.default.__esModule ? ns.default : ns.__esModule || ns.default === undefined || typeof ns.default === "function" ? ns : ns.default);`;
  const lines = [...imports].flatMap(([path, name]) => [`import * as ${name}_ns from "${/\.[cm]?js$/.test(path) ? path : `${path}.js`}";`, `const ${name} = ${prefix}_exports(${name}_ns);`]);
  return [lines.filter((line) => line.startsWith("import")).join("\n"), unwrap, lines.filter((line) => line.startsWith("const")).join("\n"), body].join("\n");
}

/** Compile schemas, by key, into the source of a module that exports a validator for each under a name of its own. */
export function compile(options: ConstructorParameters<typeof Ajv2020>[0], schemas: Map<string, Schema>, prefix: string): { code: string; names: Map<string, string> } {
  const ajv = new Ajv2020({ allErrors: true, strict: false, ...options, code: { source: true, esm: true } });
  (addFormats as unknown as (ajv: Ajv2020) => void)(ajv);
  const names = new Map<string, string>();
  for (const [key, schema] of schemas) {
    // The export's name is also the schema's key in Ajv, which reads a key with a colon as a URI.
    names.set(key, `${prefix}${names.size}`);
    ajv.addSchema(schema, names.get(key)!);
  }
  if (names.size === 0) return { code: "", names };
  const code = (standaloneCode as unknown as (ajv: Ajv2020, refs: Record<string, string>) => string)(ajv, Object.fromEntries([...names.values()].map((name) => [name, name])));
  return { code: withImports(code, prefix), names };
}

/** The modules src/generated/validators.js is made of: one per Ajv, since each names its own functions. */
export function validatorModules(document: Document): Record<string, string> {
  const parameters = new Map<string, Schema>();
  const bodies = new Map<string, Schema>();
  for (const item of Object.values(document.paths ?? {})) {
    for (const method of METHODS.filter((m) => item[m])) {
      const operation = item[method] as OperationObject;
      const id = operation.operationId;
      if (!id) continue;
      const all = [...((item.parameters as Parameter[]) ?? []), ...(operation.parameters ?? [])];
      parameters.set(`${id}:path`, parameterSchema(all, "path"));
      parameters.set(`${id}:query`, parameterSchema(all, "query"));
      const body = operation.requestBody?.content?.["application/json"]?.schema;
      if (body) bodies.set(`${id}:body`, body);
    }
  }
  const coercing = compile({ coerceTypes: true, useDefaults: true }, parameters, "parameters");
  const strict = compile({}, bodies, "bodies");
  const entries = (module: string, names: Map<string, string>) => [...names].map(([key, name]) => `  ${JSON.stringify(key)}: ${module}.${name},`);
  const index = [
    "// Generated from specs/contracts/openapi.v<N>.yaml by `task generate` - do not edit.",
    'import * as parameters from "./validators.parameters.js";',
    'import * as bodies from "./validators.bodies.js";',
    "export const validators = {",
    ...entries("parameters", coercing.names),
    ...entries("bodies", strict.names),
    "};",
    "",
  ].join("\n");
  const banner = "// Generated by `task generate` (Ajv standalone) - do not edit.\n";
  return { "validators.js": index, "validators.parameters.js": banner + (coercing.code || "export {};") + "\n", "validators.bodies.js": banner + (strict.code || "export {};") + "\n" };
}
