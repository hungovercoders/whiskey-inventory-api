// A signed-in caller for the local stack. The Worker verifies a token there
// exactly as it does when deployed - signature, issuer, audience, expiry -
// against a key local/stack.mjs made for this machine (.local/jwt.json).
// Deployed, the keys are your identity provider's.
//   node local/token.mjs <subject>     print a token, e.g. for curl
import { createPrivateKey, createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const keyFile = process.env.LOCAL_JWT_KEY ?? ".local/jwt.json";
const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function localKey() {
  if (!existsSync(keyFile)) throw new Error(`${keyFile} is missing: it is made when the local stack first starts (task dev, task features)`);
  return JSON.parse(readFileSync(keyFile, "utf8"));
}

/** A token for `subject`, valid for a day; `claims` adds to it, e.g. { scope: "beers:write" }. */
export function tokenFor(subject, key = localKey(), claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${part({ alg: "RS256", typ: "JWT", kid: "local" })}.${part({ iss: key.issuer, aud: key.audience, sub: subject, iat: now, exp: now + 86_400, ...claims })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(createPrivateKey({ key: key.private_key, format: "jwk" }));
  return `${unsigned}.${signature.toString("base64url")}`;
}

if (process.argv[1]?.endsWith("token.mjs")) console.log(tokenFor(process.argv[2] ?? "local"));
