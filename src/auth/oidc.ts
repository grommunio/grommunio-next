// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

import { base64UrlDecode } from "./pkce";
import { SignInCancelledError } from "./types";

// OpenID Connect authorization code flow for a public client, protocol part only

export class OidcError extends Error {
  // rejected: the identity provider turned the session down, only a new sign-in helps
  constructor(public code: string, message: string, public rejected = false) {
    super(message);
    this.name = "OidcError";
  }
}

export type OidcEndpoints = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  endSessionEndpoint?: string;
  // RFC 9207: the sign-in response names its issuer
  issuerInResponse: boolean;
};

export type TokenSet = {
  accessToken: string;
  // seconds
  expiresIn: number;
  refreshToken?: string;
  idToken?: string;
};

export type IdTokenClaims = {
  sub: string;
  username?: string;
};

export type AuthResponse = {
  state: string;
  code?: string;
  error?: string;
  errorDescription?: string;
  iss?: string;
};

// Parameters a sign-in response leaves in the address
export const RESPONSE_PARAMS = ["code", "state", "session_state", "iss", "error", "error_description", "error_uri"];

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const CLOCK_SKEW = 60 * 1000;
const FALLBACK_LIFETIME = 60;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, "");

// Codes and tokens travel there, plain http is accepted on the own machine only
function secureUrl(value: unknown, name: string): URL {
  let url: URL | undefined;
  try {
    if (typeof value === "string") url = new URL(value);
  } catch {
    // reported below
  }
  if (!url) throw new OidcError("invalid_configuration", `${name} is not an absolute URL`);
  const loopback = LOOPBACK_HOSTS.includes(url.hostname) || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new OidcError("invalid_configuration", `${name} must use https`);
  if (url.username || url.password) throw new OidcError("invalid_configuration", `${name} must not contain credentials`);
  return url;
}

// A discovery document could otherwise send the code or the refresh token to a foreign server
function ownEndpoint(value: unknown, name: string, origin: string): string {
  const url = secureUrl(value, name);
  if (url.origin !== origin) throw new OidcError("invalid_configuration", `${name} is not on the server of the identity provider`);
  if (url.hash) throw new OidcError("invalid_configuration", `${name} must not have a fragment`);
  return url.href;
}

export async function discover(authority: string): Promise<OidcEndpoints> {
  const issuer = withoutTrailingSlash(authority);
  const origin = secureUrl(issuer, "The identity provider").origin;
  const response = await fetch(`${issuer}/.well-known/openid-configuration`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (response.redirected || (response.url && secureUrl(response.url, "The discovery document").origin !== origin)) {
    throw new OidcError("invalid_configuration", "The discovery document is not on the server of the identity provider");
  }
  if (!response.ok) throw new OidcError("discovery_failed", `The identity provider could not be reached (${response.status})`);
  const doc: unknown = await response.json().catch(() => undefined);
  if (!isRecord(doc)) throw new OidcError("discovery_failed", "The identity provider sent no discovery document");
  if (typeof doc.issuer !== "string" || withoutTrailingSlash(doc.issuer) !== issuer) {
    throw new OidcError("issuer_mismatch", "The identity provider names another issuer than the configured one");
  }
  const methods = doc.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) {
    throw new OidcError("invalid_configuration", "The identity provider does not support PKCE with S256");
  }
  return {
    issuer: doc.issuer,
    authorizationEndpoint: ownEndpoint(doc.authorization_endpoint, "authorization_endpoint", origin),
    tokenEndpoint: ownEndpoint(doc.token_endpoint, "token_endpoint", origin),
    endSessionEndpoint: doc.end_session_endpoint === undefined ? undefined
      : ownEndpoint(doc.end_session_endpoint, "end_session_endpoint", origin),
    issuerInResponse: doc.authorization_response_iss_parameter_supported === true,
  };
}

export type AuthorizationRequest = {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  nonce: string;
  challenge: string;
  loginHint?: string;
  // "login" makes the identity provider ask although it knows the browser
  prompt?: string;
};

export function authorizationUrl(endpoints: OidcEndpoints, request: AuthorizationRequest): string {
  const url = new URL(endpoints.authorizationEndpoint);
  const params: Record<string, string | undefined> = {
    response_type: "code",
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    scope: request.scopes.join(" "),
    state: request.state,
    nonce: request.nonce,
    code_challenge: request.challenge,
    code_challenge_method: "S256",
    login_hint: request.loginHint,
    prompt: request.prompt,
  };
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  return url.href;
}

// Null when the address carries no sign-in response
export function parseAuthResponse(search: string): AuthResponse | null {
  const params = new URLSearchParams(search.replace(/^\?/, ""));
  const state = params.get("state");
  const code = params.get("code") || undefined;
  const error = params.get("error") || undefined;
  if (!state || (!code && !error)) return null;
  return { state, code, error, errorDescription: params.get("error_description") || undefined, iss: params.get("iss") || undefined };
}

// Hands out the code of a response that really comes from this identity provider
export function authorizationCode(endpoints: OidcEndpoints, response: AuthResponse): string {
  if (response.iss ? response.iss !== endpoints.issuer : endpoints.issuerInResponse) {
    throw new OidcError("issuer_mismatch", "The sign-in response comes from another identity provider");
  }
  if (response.error === "access_denied") throw new SignInCancelledError(response.errorDescription);
  if (response.error) throw new OidcError(response.error, response.errorDescription || `The identity provider refused the sign-in (${response.error})`);
  if (!response.code) throw new OidcError("invalid_response", "The sign-in response carries no code");
  return response.code;
}

function decodeSegment(segment: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlDecode(segment)));
  } catch {
    return undefined;
  }
}

const jwtClaims = (jwt: string): unknown => {
  const parts = jwt.split(".");
  return parts.length === 3 ? decodeSegment(parts[1]) : undefined;
};

const TRANSIENT = ["temporarily_unavailable", "server_error", "slow_down"];

async function tokenRequest(endpoints: OidcEndpoints, params: Record<string, string>): Promise<TokenSet> {
  // A network failure stays the TypeError of fetch, callers tell it apart from a refusal by that
  const response = await fetch(endpoints.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = isRecord(body) && typeof body.error === "string" ? body.error : undefined;
    const description = isRecord(body) && typeof body.error_description === "string" ? body.error_description : undefined;
    const rejected = Boolean(code) && [400, 401, 403].includes(response.status) && !TRANSIENT.includes(code!);
    throw new OidcError(code || "token_request_failed", description || `The identity provider issued no token (${code || response.status})`, rejected);
  }
  if (!isRecord(body) || typeof body.access_token !== "string" || !body.access_token) {
    throw new OidcError("invalid_response", "The identity provider issued no access token");
  }
  if (typeof body.token_type !== "string" || body.token_type.toLowerCase() !== "bearer") {
    throw new OidcError("invalid_response", "The identity provider issued a token of an unknown type");
  }
  let expiresIn = typeof body.expires_in === "number" ? body.expires_in : Number.NaN;
  if (!(expiresIn > 0)) {
    const claims = jwtClaims(body.access_token);
    expiresIn = isRecord(claims) && typeof claims.exp === "number" ? claims.exp - Date.now() / 1000 : FALLBACK_LIFETIME;
  }
  return {
    accessToken: body.access_token,
    expiresIn: expiresIn > 0 ? expiresIn : FALLBACK_LIFETIME,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined,
    idToken: typeof body.id_token === "string" && body.id_token ? body.id_token : undefined,
  };
}

export function exchangeCode(endpoints: OidcEndpoints, request: { clientId: string; redirectUri: string; code: string; verifier: string }): Promise<TokenSet> {
  return tokenRequest(endpoints, {
    grant_type: "authorization_code",
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    code: request.code,
    code_verifier: request.verifier,
  });
}

export function refreshTokens(endpoints: OidcEndpoints, request: { clientId: string; refreshToken: string }): Promise<TokenSet> {
  return tokenRequest(endpoints, {
    grant_type: "refresh_token",
    client_id: request.clientId,
    refresh_token: request.refreshToken,
  });
}

// The token comes straight from the token endpoint over TLS, which stands in for
// checking its signature (OpenID Connect Core 3.1.3.7). The claims still have to fit.
// A token that fresh is measured against the time the server issued it at: the clock
// of this device may be wrong, and that must neither block the sign-in nor end a session.
export function validateIdToken(idToken: string, expected: { issuer: string; clientId: string; nonce?: string }): IdTokenClaims {
  const invalid = (reason: string) => new OidcError("invalid_id_token", `The identity provider sent an invalid ID token: ${reason}`, true);
  const claims = jwtClaims(idToken);
  if (!isRecord(claims)) throw invalid("it cannot be read");
  if (claims.iss !== expected.issuer) throw invalid("it comes from another issuer");
  const audiences: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expected.clientId)) throw invalid("it was issued for another application");
  if (claims.azp !== undefined && claims.azp !== expected.clientId) throw invalid("it was issued to another application");
  if (typeof claims.exp !== "number") throw invalid("it has no expiry");
  if (typeof claims.iat === "number") {
    if (claims.exp <= claims.iat) throw invalid("it has expired");
  } else if (claims.exp * 1000 <= Date.now() - CLOCK_SKEW) {
    // Only this clock says so, which is no refusal by the identity provider
    throw new OidcError("invalid_id_token", "The identity provider sent an ID token that has expired. Please check the clock of this device.");
  }
  if (typeof claims.sub !== "string" || !claims.sub) throw invalid("it names no user");
  if (expected.nonce !== undefined && claims.nonce !== expected.nonce) throw invalid("it does not belong to this sign-in");
  const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
  return { sub: claims.sub, username: text(claims.preferred_username) || text(claims.email) };
}

// Null when the identity provider offers no sign-out
export function endSessionUrl(endpoints: OidcEndpoints, request: { clientId: string; postLogoutRedirectUri: string; idToken?: string }): string | null {
  if (!endpoints.endSessionEndpoint) return null;
  const url = new URL(endpoints.endSessionEndpoint);
  url.searchParams.set("client_id", request.clientId);
  url.searchParams.set("post_logout_redirect_uri", request.postLogoutRedirectUri);
  if (request.idToken) url.searchParams.set("id_token_hint", request.idToken);
  return url.href;
}
