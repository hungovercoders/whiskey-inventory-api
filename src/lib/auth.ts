// Sign-in, from the contract's `security`: an operation the contract secures
// is only called for a request that carries a valid bearer JWT. Which tokens
// are valid is the deployment's to say, as vars of the Worker:
//   JWT_ISSUER    the token's `iss`, e.g. https://example.eu.auth0.com/
//   JWT_AUDIENCE  the token's `aud`; several, separated by commas, accept any of them
//   JWT_JWKS_URL  where the issuer's public keys are; without it they are found
//                 through the issuer's OpenID configuration
//   JWT_JWKS      the keys themselves, as a JSON Web Key Set - the local stack's
// With no issuer, nobody is signed in: every secured operation answers 401.
import { createLocalJWKSet, createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";

/** Who is calling, from the token the router verified. */
export type Caller = { subject: string; claims: Record<string, unknown> };

export type AuthSettings = { JWT_ISSUER?: string; JWT_AUDIENCE?: string; JWT_JWKS_URL?: string; JWT_JWKS?: string };

// The keys are kept for the life of the isolate; jose fetches a remote set
// again when a token names a key it has not seen.
let keys: { of: string; get: JWTVerifyGetKey } | undefined;

async function keysFor(settings: AuthSettings): Promise<JWTVerifyGetKey> {
  const of = settings.JWT_JWKS ?? settings.JWT_JWKS_URL ?? settings.JWT_ISSUER!;
  if (keys?.of === of) return keys.get;
  let get: JWTVerifyGetKey;
  if (settings.JWT_JWKS) {
    get = createLocalJWKSet(JSON.parse(settings.JWT_JWKS));
  } else {
    let url = settings.JWT_JWKS_URL;
    if (!url) {
      const discovery = await fetch(new URL(".well-known/openid-configuration", settings.JWT_ISSUER!.replace(/\/?$/, "/")));
      if (!discovery.ok) throw new Error(`the issuer's OpenID configuration answered ${discovery.status}`);
      url = ((await discovery.json()) as { jwks_uri?: string }).jwks_uri;
      if (!url) throw new Error("the issuer's OpenID configuration has no jwks_uri");
    }
    get = createRemoteJWKSet(new URL(url));
  }
  keys = { of, get };
  return get;
}

/** Why a request is not from a signed-in caller - for the log, never for the caller. */
export class NotSignedIn extends Error {}

/** The caller a request's Authorization header proves, or NotSignedIn. */
export async function callerOf(request: Request, settings: AuthSettings): Promise<Caller> {
  const token = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) throw new NotSignedIn("no bearer token");
  if (!settings.JWT_ISSUER) throw new NotSignedIn("JWT_ISSUER is not set, so no token can be accepted");
  const audience = (settings.JWT_AUDIENCE ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  try {
    const { payload } = await jwtVerify(token, await keysFor(settings), {
      issuer: settings.JWT_ISSUER,
      ...(audience.length > 0 ? { audience } : {}),
      algorithms: ["RS256", "RS384", "RS512", "ES256", "ES384", "PS256", "EdDSA"],
    });
    if (typeof payload.sub !== "string" || payload.sub === "") throw new NotSignedIn("the token has no subject");
    return { subject: payload.sub, claims: payload };
  } catch (error) {
    if (error instanceof NotSignedIn) throw error;
    throw new NotSignedIn((error as Error).message);
  }
}

/** The scopes a token carries: `scope`, space separated (OAuth 2), or `scp`, a list or the same. */
export function scopesOf(caller: Caller): string[] {
  return [caller.claims.scope, caller.claims.scp].flatMap((claim) => (typeof claim === "string" ? claim.split(" ") : Array.isArray(claim) ? claim.map(String) : [])).filter(Boolean);
}
