import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OidcError, authorizationCode, authorizationUrl, discover, endSessionUrl, exchangeCode, parseAuthResponse,
  refreshTokens, validateIdToken,
} from "../oidc";
import type { OidcEndpoints } from "../oidc";
import { base64UrlEncode } from "../pkce";
import { isSignInCancelled } from "../types";

const AUTHORITY = "https://id.example.com/realms/demo";

const document = (extra: Record<string, unknown> = {}) => ({
  issuer: AUTHORITY,
  authorization_endpoint: `${AUTHORITY}/protocol/openid-connect/auth`,
  token_endpoint: `${AUTHORITY}/protocol/openid-connect/token`,
  end_session_endpoint: `${AUTHORITY}/protocol/openid-connect/logout`,
  code_challenge_methods_supported: ["plain", "S256"],
  ...extra,
});

const endpoints: OidcEndpoints = {
  issuer: AUTHORITY,
  authorizationEndpoint: `${AUTHORITY}/protocol/openid-connect/auth`,
  tokenEndpoint: `${AUTHORITY}/protocol/openid-connect/token`,
  endSessionEndpoint: `${AUTHORITY}/protocol/openid-connect/logout`,
  issuerInResponse: false,
};

const reply = (body: unknown, status = 200, extra: Record<string, unknown> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  url: "",
  redirected: false,
  json: async () => {
    if (body === undefined) throw new SyntaxError("no JSON");
    return body;
  },
  ...extra,
});

function stubFetch(body: unknown, status = 200, extra: Record<string, unknown> = {}) {
  const fetchMock = vi.fn<(url: string, init: any) => Promise<ReturnType<typeof reply>>>(async () => reply(body, status, extra));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const encode = (value: unknown) => base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
const jwt = (claims: Record<string, unknown>) => `${encode({ alg: "RS256" })}.${encode(claims)}.c2ln`;
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

const code = (promise: Promise<unknown>) => promise.then(() => "resolved", err => (err as OidcError).code);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("discover", () => {
  it("reads the endpoints below the authority without cookies, cache or redirects", async () => {
    const fetchMock = stubFetch(document({ authorization_response_iss_parameter_supported: true }));
    expect(await discover(AUTHORITY)).toEqual({ ...endpoints, issuerInResponse: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${AUTHORITY}/.well-known/openid-configuration`);
    expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
  });

  it("does not mind a trailing slash on the configured authority", async () => {
    const fetchMock = stubFetch(document());
    expect((await discover(`${AUTHORITY}/`)).issuer).toBe(AUTHORITY);
    expect(fetchMock.mock.calls[0][0]).toBe(`${AUTHORITY}/.well-known/openid-configuration`);
  });

  it("works without a sign-out endpoint", async () => {
    stubFetch(document({ end_session_endpoint: undefined }));
    expect((await discover(AUTHORITY)).endSessionEndpoint).toBeUndefined();
  });

  it.each([
    ["http://id.example.com/realms/demo"],
    ["ftp://id.example.com/realms/demo"],
    ["https://user:secret@id.example.com/realms/demo"],
    ["id.example.com"],
  ])("asks nothing of the authority %s", async authority => {
    const fetchMock = stubFetch(document({ issuer: authority }));
    expect(await code(discover(authority))).toBe("invalid_configuration");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts plain http on the own machine", async () => {
    const local = "http://localhost:8080/realms/demo";
    stubFetch({ issuer: local, authorization_endpoint: `${local}/auth`, token_endpoint: `${local}/token` });
    expect((await discover(local)).tokenEndpoint).toBe(`${local}/token`);
  });

  it.each([
    ["another realm", "https://id.example.com/realms/other"],
    ["another host", "https://evil.example.com/realms/demo"],
    ["a longer path", `${AUTHORITY}/x`],
    ["nothing", undefined],
    ["no string", 5],
  ])("refuses a document whose issuer is %s", async (_name, issuer) => {
    stubFetch(document({ issuer }));
    expect(await code(discover(AUTHORITY))).toBe("issuer_mismatch");
  });

  it.each([
    ["authorization_endpoint", "https://evil.example.com/auth"],
    ["token_endpoint", "https://evil.example.com/token"],
    ["end_session_endpoint", "https://evil.example.com/logout"],
    ["token_endpoint", "https://id.example.com:8443/token"],
    ["token_endpoint", "https://id.example.com.evil.example/token"],
    ["token_endpoint", "https://id.example.com@evil.example/token"],
  ])("refuses a %s on another origin (%s)", async (name, url) => {
    stubFetch(document({ [name]: url }));
    expect(await code(discover(AUTHORITY))).toBe("invalid_configuration");
  });

  it.each([
    ["authorization_endpoint", "http://id.example.com/realms/demo/auth"],
    ["token_endpoint", "http://id.example.com/realms/demo/token"],
    ["end_session_endpoint", "http://id.example.com/realms/demo/logout"],
    ["token_endpoint", "javascript:alert(1)"],
    ["token_endpoint", "/realms/demo/token"],
    ["token_endpoint", undefined],
    ["authorization_endpoint", null],
    ["end_session_endpoint", null],
  ])("refuses a %s that is not an https address (%s)", async (name, url) => {
    stubFetch(document({ [name]: url }));
    expect(await code(discover(AUTHORITY))).toBe("invalid_configuration");
  });

  it("refuses a document that was fetched from another origin", async () => {
    stubFetch(document(), 200, { url: "https://evil.example.com/.well-known/openid-configuration" });
    expect(await code(discover(AUTHORITY))).toBe("invalid_configuration");
    stubFetch(document(), 200, { redirected: true, url: `${AUTHORITY}/elsewhere` });
    expect(await code(discover(AUTHORITY))).toBe("invalid_configuration");
  });

  it("refuses a provider without S256", async () => {
    stubFetch(document({ code_challenge_methods_supported: ["plain"] }));
    expect(await code(discover(AUTHORITY))).toBe("invalid_configuration");
  });

  it("reports a missing or broken document", async () => {
    stubFetch(document(), 404);
    expect(await code(discover(AUTHORITY))).toBe("discovery_failed");
    stubFetch(undefined);
    expect(await code(discover(AUTHORITY))).toBe("discovery_failed");
    stubFetch([document()]);
    expect(await code(discover(AUTHORITY))).toBe("discovery_failed");
  });

  it("leaves a network failure as it is", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(discover(AUTHORITY)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("authorizationUrl", () => {
  it("asks for a code with state, nonce and an S256 challenge", () => {
    const url = new URL(authorizationUrl(endpoints, {
      clientId: "next",
      redirectUri: "https://mail.example.com/next/",
      scopes: ["openid", "profile", "gromox_graph"],
      state: "st",
      nonce: "no",
      challenge: "ch",
    }));
    expect(url.origin + url.pathname).toBe(endpoints.authorizationEndpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "next",
      redirect_uri: "https://mail.example.com/next/",
      scope: "openid profile gromox_graph",
      state: "st",
      nonce: "no",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });

  it("adds the login hint when there is one", () => {
    const url = new URL(authorizationUrl(endpoints, { clientId: "next", redirectUri: "https://a/", scopes: ["openid"], state: "s", nonce: "n", challenge: "c", loginHint: "a&b=c@example.com" }));
    expect(url.searchParams.get("login_hint")).toBe("a&b=c@example.com");
    expect(url.searchParams.getAll("client_id")).toEqual(["next"]);
  });
});

describe("parseAuthResponse", () => {
  it("reads a code or an error together with the state", () => {
    expect(parseAuthResponse("?code=c&state=s&session_state=x&iss=https%3A%2F%2Fid")).toEqual({ state: "s", code: "c", error: undefined, errorDescription: undefined, iss: "https://id" });
    expect(parseAuthResponse("error=access_denied&error_description=No&state=s")).toMatchObject({ state: "s", error: "access_denied", errorDescription: "No" });
  });

  it("sees no response in any other address", () => {
    expect(parseAuthResponse("")).toBeNull();
    expect(parseAuthResponse("?code=c")).toBeNull();
    expect(parseAuthResponse("?state=s")).toBeNull();
    expect(parseAuthResponse("?redirect=%2Fmail&state=")).toBeNull();
  });
});

describe("authorizationCode", () => {
  it("hands out the code", () => {
    expect(authorizationCode(endpoints, { state: "s", code: "c" })).toBe("c");
    expect(authorizationCode({ ...endpoints, issuerInResponse: true }, { state: "s", code: "c", iss: AUTHORITY })).toBe("c");
  });

  it("refuses a response of another issuer", () => {
    expect(() => authorizationCode(endpoints, { state: "s", code: "c", iss: "https://evil.example.com" })).toThrow(OidcError);
  });

  it("insists on the issuer when the provider announced it", () => {
    expect(() => authorizationCode({ ...endpoints, issuerInResponse: true }, { state: "s", code: "c" })).toThrow(/another identity provider/);
  });

  it("treats a denied sign-in as cancelled and reports other errors", () => {
    let caught: unknown;
    try { authorizationCode(endpoints, { state: "s", error: "access_denied" }); } catch (err) { caught = err; }
    expect(isSignInCancelled(caught)).toBe(true);
    try { authorizationCode(endpoints, { state: "s", error: "invalid_scope", errorDescription: "Unknown scope" }); } catch (err) { caught = err; }
    expect(caught).toMatchObject({ code: "invalid_scope", message: "Unknown scope" });
  });
});

describe("token requests", () => {
  const tokens = { access_token: "at", token_type: "Bearer", expires_in: 300, refresh_token: "rt", id_token: "idt" };

  it("redeems the code with the verifier as a form post", async () => {
    const fetchMock = stubFetch(tokens);
    expect(await exchangeCode(endpoints, { clientId: "next", redirectUri: "https://mail.example.com/", code: "c", verifier: "v" }))
      .toEqual({ accessToken: "at", expiresIn: 300, refreshToken: "rt", idToken: "idt" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(endpoints.tokenEndpoint);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error", cache: "no-store" });
    expect(init.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({
      grant_type: "authorization_code",
      client_id: "next",
      redirect_uri: "https://mail.example.com/",
      code: "c",
      code_verifier: "v",
    });
  });

  it("renews with the refresh token", async () => {
    const fetchMock = stubFetch({ access_token: "at2", token_type: "bearer", expires_in: 60 });
    expect(await refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" }))
      .toEqual({ accessToken: "at2", expiresIn: 60, refreshToken: undefined, idToken: undefined });
    expect(Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[0][1].body))).toEqual({ grant_type: "refresh_token", client_id: "next", refresh_token: "rt" });
  });

  it("takes the lifetime from the token when the response has none", async () => {
    stubFetch({ access_token: jwt({ exp: Math.floor(Date.now() / 1000) + 600 }), token_type: "Bearer" });
    const got = await refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" });
    expect(got.expiresIn).toBeGreaterThan(590);
    expect(got.expiresIn).toBeLessThanOrEqual(600);
    stubFetch({ access_token: "opaque", token_type: "Bearer", expires_in: -5 });
    expect((await refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" })).expiresIn).toBe(60);
  });

  it.each([
    [400, "invalid_grant"],
    [401, "invalid_client"],
    [400, "unauthorized_client"],
  ])("marks a refusal (%i %s) as the end of the session", async (status, error) => {
    stubFetch({ error, error_description: "Token is not active" }, status);
    await expect(refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" }))
      .rejects.toMatchObject({ code: error, rejected: true, message: "Token is not active" });
  });

  it.each([
    [500, { error: "server_error" }],
    [503, undefined],
    [400, { error: "temporarily_unavailable" }],
    [400, undefined],
    [404, "Not found"],
    [429, { error: "invalid_grant" }],
  ])("does not give the session up on a failure of the server (%i)", async (status, body) => {
    stubFetch(body, status);
    await expect(refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" })).rejects.toMatchObject({ rejected: false });
  });

  it.each([
    [{ token_type: "Bearer" }],
    [{ access_token: "", token_type: "Bearer" }],
    [{ access_token: "at" }],
    [{ access_token: "at", token_type: "mac" }],
    [undefined],
    ["at"],
  ])("refuses a response without a bearer token (%j)", async body => {
    stubFetch(body);
    expect(await code(refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" }))).toBe("invalid_response");
  });

  it("leaves a network failure as it is", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(refreshTokens(endpoints, { clientId: "next", refreshToken: "rt" })).rejects.toBeInstanceOf(TypeError);
  });
});

describe("validateIdToken", () => {
  const expected = { issuer: AUTHORITY, clientId: "next", nonce: "n-1" };
  const claims = (extra: Record<string, unknown> = {}) => ({ iss: AUTHORITY, aud: "next", sub: "user-1", exp: inAnHour(), nonce: "n-1", ...extra });

  it("hands out the user of a fitting token", () => {
    expect(validateIdToken(jwt(claims({ preferred_username: "anna" })), expected)).toEqual({ sub: "user-1", username: "anna" });
    expect(validateIdToken(jwt(claims({ aud: ["account", "next"], azp: "next", email: "anna@example.com" })), expected)).toEqual({ sub: "user-1", username: "anna@example.com" });
    expect(validateIdToken(jwt(claims({ name: "Zoë Müller" })), expected)).toEqual({ sub: "user-1", username: undefined });
  });

  it("checks the nonce only when one is expected", () => {
    expect(validateIdToken(jwt(claims({ nonce: undefined })), { issuer: AUTHORITY, clientId: "next" }).sub).toBe("user-1");
  });

  it.each([
    ["another nonce", claims({ nonce: "n-2" })],
    ["no nonce", claims({ nonce: undefined })],
    ["another issuer", claims({ iss: "https://evil.example.com/realms/demo" })],
    ["an issuer with a trailing slash", claims({ iss: `${AUTHORITY}/` })],
    ["another audience", claims({ aud: "other" })],
    ["a list without this client", claims({ aud: ["a", "b"] })],
    ["no audience", claims({ aud: undefined })],
    ["another authorized party", claims({ aud: ["next", "other"], azp: "other" })],
    ["an expiry in the past", claims({ exp: Math.floor(Date.now() / 1000) - 3600 })],
    ["no expiry", claims({ exp: undefined })],
    ["no subject", claims({ sub: "" })],
    ["a subject that is no string", claims({ sub: 7 })],
  ])("refuses a token with %s", (_name, payload) => {
    expect(() => validateIdToken(jwt(payload), expected)).toThrow(OidcError);
  });

  it("measures the expiry against the time of issue, not against the clock of this device", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const issued = Math.floor(Date.now() / 1000);
      const token = jwt(claims({ iat: issued, exp: issued + 300 }));
      // Seven minutes fast, and slow by a day
      vi.setSystemTime((issued + 420) * 1000);
      expect(validateIdToken(token, expected).sub).toBe("user-1");
      vi.setSystemTime((issued - 86400) * 1000);
      expect(validateIdToken(token, expected).sub).toBe("user-1");
      expect(() => validateIdToken(jwt(claims({ iat: issued, exp: issued })), expected)).toThrow(/expired/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not take an expiry by the local clock alone for a refusal", () => {
    let caught: unknown;
    try { validateIdToken(jwt(claims({ exp: Math.floor(Date.now() / 1000) - 3600 })), expected); } catch (err) { caught = err; }
    expect(caught).toMatchObject({ code: "invalid_id_token", rejected: false, message: expect.stringContaining("clock") });
  });

  it.each([["garbage"], ["a.b"], ["a.b.c.d"], [`x.${encode([1])}.y`], ["x.!!!.y"], [""]])("refuses %j", token => {
    let caught: unknown;
    try { validateIdToken(token, expected); } catch (err) { caught = err; }
    expect(caught).toMatchObject({ code: "invalid_id_token", rejected: true });
  });
});

describe("endSessionUrl", () => {
  it("names the client, the way back and the session to end", () => {
    const url = new URL(endSessionUrl(endpoints, { clientId: "next", postLogoutRedirectUri: "https://mail.example.com/next/", idToken: "idt" })!);
    expect(url.origin + url.pathname).toBe(endpoints.endSessionEndpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: "next", post_logout_redirect_uri: "https://mail.example.com/next/", id_token_hint: "idt" });
  });

  it("leaves the hint out when the token is gone", () => {
    expect(new URL(endSessionUrl(endpoints, { clientId: "next", postLogoutRedirectUri: "https://a/" })!).searchParams.has("id_token_hint")).toBe(false);
  });

  it("is null without a sign-out endpoint", () => {
    expect(endSessionUrl({ ...endpoints, endSessionEndpoint: undefined }, { clientId: "next", postLogoutRedirectUri: "https://a/" })).toBeNull();
  });
});
