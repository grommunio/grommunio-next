import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../config";
import { GROMMUNIO_AUTH_WINDOW_PREFIX } from "../../azure/authFrame";
import { ASK_LOGIN_KEY, GrommunioSession, PENDING_PREFIX, SESSION_KEY, SIGN_OUT_KEY } from "../grommunioProvider";
import { base64UrlEncode, challengeFor } from "../pkce";
import { SIGN_IN_REQUIRED, isSignInCancelled } from "../types";

const AUTHORITY = "https://id.example.com/realms/demo";
const TOKEN_ENDPOINT = `${AUTHORITY}/protocol/openid-connect/token`;
const ORIGIN = window.location.origin;

const discovery = (extra: Record<string, unknown> = {}) => ({
  issuer: AUTHORITY,
  authorization_endpoint: `${AUTHORITY}/protocol/openid-connect/auth`,
  token_endpoint: TOKEN_ENDPOINT,
  end_session_endpoint: `${AUTHORITY}/protocol/openid-connect/logout`,
  ...extra,
});

const makeConfig = (extra: Partial<AppConfig> = {}): AppConfig => ({
  backends: ["grommunio"],
  appId: "",
  authority: "https://login.microsoftonline.com/common",
  redirectUri: `${ORIGIN}/`,
  scopes: ["User.Read"],
  graphBaseUrl: "https://graph.microsoft.com/",
  graphVersion: "v1.0",
  interactionType: "redirect",
  grommunio: {
    authority: AUTHORITY,
    clientId: "next",
    scopes: ["openid", "profile", "gromox_graph"],
    graphBaseUrl: "https://mail.example.com/",
  },
  ...extra,
});

const encode = (value: unknown) => base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
const jwt = (claims: Record<string, unknown>) => `${encode({ alg: "RS256" })}.${encode(claims)}.c2ln`;
const idToken = (extra: Record<string, unknown> = {}) => jwt({
  iss: AUTHORITY, aud: "next", sub: "user-1", preferred_username: "anna", exp: Math.floor(Date.now() / 1000) + 3600, ...extra,
});

type Reply = { status?: number; body?: unknown };
type TokenHandler = (params: URLSearchParams) => Reply | Promise<Reply>;

let discoveryDoc: Record<string, unknown>;
let discoveryFails: boolean;
let tokenHandler: ReturnType<typeof vi.fn<TokenHandler>>;
let fetchMock: ReturnType<typeof vi.fn>;

const response = ({ status = 200, body }: Reply) => ({
  ok: status >= 200 && status < 300,
  status,
  url: "",
  redirected: false,
  json: async () => {
    if (body === undefined) throw new SyntaxError("no JSON");
    return body;
  },
});

// Timers may be faked, the queue of finished I/O is not
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function until(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i++) await tick();
  if (!condition()) throw new Error("Condition was never met");
}
async function settle() {
  for (let i = 0; i < 20; i++) await tick();
}

const tokenCalls = () => tokenHandler.mock.calls.map(([params]) => Object.fromEntries(params));
const tokens = (n: number | string, extra: Record<string, unknown> = {}) => ({
  body: { access_token: `at-${n}`, token_type: "Bearer", expires_in: 300, refresh_token: `rt-${n}`, ...extra },
});
const outcome = (promise: Promise<unknown>) => promise.then(value => ({ value }), error => ({ error }));

// The windows of one browser, as far as they can reach each other
class Hub {
  muted = false;
  private windows: Array<(data: unknown) => void> = [];

  join(receive: (data: unknown) => void): (data: unknown) => void {
    this.windows.push(receive);
    return data => {
      if (this.muted) return;
      const others = this.windows.filter(other => other !== receive);
      void Promise.resolve().then(() => others.forEach(other => other(data)));
    };
  }
}

// Set by a test whose sessions are windows that hear each other
let hub: Hub | undefined;

function create(config = makeConfig(), canAsk = true) {
  const events = { onInteractionRequired: vi.fn(() => canAsk), onAccountGone: vi.fn() };
  const navigate = vi.fn<(url: string) => void>();
  const popups: FakePopup[] = [];
  let blocked = false;
  const openPopup = vi.fn((name: string) => {
    if (blocked) return null;
    const popup = new FakePopup(name);
    popups.push(popup);
    return popup;
  });
  const openChannel = (_name: string, receive: (data: unknown) => void) => hub?.join(receive);
  const session = new GrommunioSession(config, events, { navigate, openPopup, openChannel, exclusive: (_name, fn) => fn() });
  return { session, events, navigate, openPopup, popups, blockPopups: () => { blocked = true; } };
}

class FakePopup {
  closed = false;
  location = { origin: "null", search: "", assign: vi.fn<(url: string) => void>() };
  close = vi.fn(() => { this.closed = true; });

  constructor(public name: string) {}

  async request(): Promise<URL> {
    await until(() => this.location.assign.mock.calls.length > 0);
    return new URL(this.location.assign.mock.calls[0][0]);
  }

  comeBack(search: string) {
    this.location.origin = ORIGIN;
    this.location.search = search;
  }
}

// Starts a sign-in by redirect and hands back where the browser was sent
async function leave(ctx: ReturnType<typeof create>): Promise<URL> {
  const calls = ctx.navigate.mock.calls.length;
  void ctx.session.signIn();
  await until(() => ctx.navigate.mock.calls.length > calls);
  return new URL(ctx.navigate.mock.calls[calls][0]);
}

// The page as it loads when the identity provider sends the browser back
async function comeBack(search: string, config = makeConfig(), canAsk = true) {
  window.history.replaceState(null, "", `/${search}`);
  const ctx = create(config, canAsk);
  await ctx.session.init();
  return ctx;
}

// A whole sign-in, ends on a freshly loaded page with a session
async function signedIn(config = makeConfig(), canAsk = true, reply: Record<string, unknown> = {}) {
  const request = await leave(create(config));
  tokenHandler.mockImplementationOnce(() => tokens(1, { id_token: idToken({ nonce: request.searchParams.get("nonce") }), ...reply }));
  return comeBack(`?code=code-1&state=${request.searchParams.get("state")}`, config, canAsk);
}

const storedSession = () => JSON.parse(window.sessionStorage.getItem(SESSION_KEY) || "null");
const pendingKeys = () => Object.keys(window.sessionStorage).filter(key => key.startsWith(PENDING_PREFIX));
const everythingStored = () => JSON.stringify([{ ...window.sessionStorage }, { ...window.localStorage }]);

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  hub = undefined;
  discoveryDoc = discovery();
  discoveryFails = false;
  tokenHandler = vi.fn<TokenHandler>(() => ({ status: 400, body: { error: "invalid_grant" } }));
  fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === `${AUTHORITY}/.well-known/openid-configuration`) {
      if (discoveryFails) throw new TypeError("Failed to fetch");
      return response({ body: discoveryDoc });
    }
    if (url === TOKEN_ENDPOINT) return response(await tokenHandler(new URLSearchParams(String(init?.body))));
    throw new TypeError("Failed to fetch");
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GrommunioSession", () => {
  it("describes an organisation account on the configured server", () => {
    const { session } = create();
    expect(session.kind).toBe("grommunio");
    expect(session.graphBaseUrl).toBe("https://mail.example.com/");
    expect(session.graphVersion).toBe("v1.0");
    expect(session.personal).toBe(false);
    expect(session.accountPageUrl).toBeNull();
    expect(session.accounts()).toEqual([]);
    expect(session.accountId).toBeUndefined();
    expect(session.hasSession()).toBe(false);
    expect("switchAccount" in session).toBe(false);
  });

  it("cannot be created without a grommunio section", () => {
    expect(() => create(makeConfig({ grommunio: undefined }))).toThrow(/not configured/);
  });

  it("fails a request with SignInRequired while nobody is signed in", async () => {
    const { session, events } = create();
    await Promise.all([session.init(), session.init()]);
    await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
    expect(events.onInteractionRequired).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("sign-in by redirect", () => {
    it("sends the browser to the identity provider with state, nonce and an S256 challenge", async () => {
      const request = await leave(create());
      expect(request.origin + request.pathname).toBe(discoveryDoc.authorization_endpoint);
      const params = Object.fromEntries(request.searchParams);
      expect(params).toMatchObject({
        response_type: "code",
        client_id: "next",
        redirect_uri: `${ORIGIN}/`,
        scope: "openid profile gromox_graph",
        code_challenge_method: "S256",
      });
      expect(params.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params.nonce).not.toBe(params.state);
      expect(pendingKeys()).toEqual([PENDING_PREFIX + params.state]);
      const pending = JSON.parse(window.sessionStorage.getItem(PENDING_PREFIX + params.state)!);
      expect(pending).toMatchObject({ nonce: params.nonce, mode: "redirect", returnTo: "/" });
      expect(await challengeFor(pending.verifier)).toBe(params.code_challenge);
      expect(request.href).not.toContain(pending.verifier);
      expect(window.localStorage.length).toBe(0);
    });

    it("always asks for the openid scope", async () => {
      const config = makeConfig();
      config.grommunio!.scopes = ["gromox_graph"];
      expect((await leave(create(config))).searchParams.get("scope")).toBe("openid gromox_graph");
    });

    it("uses the configured redirect address wherever the sign-in starts", async () => {
      window.history.replaceState(null, "", "/calendar/week?x=1#top");
      const request = await leave(create(makeConfig({ redirectUri: `${ORIGIN}/app/`, silentRedirectUri: `${ORIGIN}/blank.html` })));
      expect(request.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/app/`);
    });

    it("uses a new state, nonce and verifier for every attempt", async () => {
      const ctx = create();
      const first = await leave(ctx);
      const second = await leave(ctx);
      for (const name of ["state", "nonce", "code_challenge"]) expect(second.searchParams.get(name)).not.toBe(first.searchParams.get(name));
      expect(pendingKeys()).toHaveLength(2);
    });

    it("forgets attempts that were given up long ago", async () => {
      window.sessionStorage.setItem(`${PENDING_PREFIX}old`, JSON.stringify({ verifier: "v", nonce: "n", mode: "redirect", returnTo: "/", created: Date.now() - 2 * 3600 * 1000 }));
      window.sessionStorage.setItem(`${PENDING_PREFIX}broken`, "{");
      const request = await leave(create());
      expect(pendingKeys()).toEqual([PENDING_PREFIX + request.searchParams.get("state")]);
    });

    it("redeems the code once and keeps the access token out of the storage", async () => {
      const request = await leave(create());
      const state = request.searchParams.get("state")!;
      const verifier = JSON.parse(window.sessionStorage.getItem(PENDING_PREFIX + state)!).verifier;
      const id = idToken({ nonce: request.searchParams.get("nonce") });
      tokenHandler.mockImplementationOnce(() => tokens(1, { id_token: id }));
      const { session, events } = await comeBack(`?code=code-1&state=${state}&session_state=abc&iss=${encodeURIComponent(AUTHORITY)}`);

      expect(tokenCalls()).toEqual([{ grant_type: "authorization_code", client_id: "next", redirect_uri: `${ORIGIN}/`, code: "code-1", code_verifier: verifier }]);
      expect(session.hasSession()).toBe(true);
      expect(session.accountId).toBe("grommunio:mail.example.com:user-1");
      expect(session.takeSignInError()).toBeUndefined();
      expect(await session.getAccessToken()).toBe("at-1");
      expect(tokenHandler).toHaveBeenCalledTimes(1);
      expect(events.onInteractionRequired).not.toHaveBeenCalled();

      expect(window.location.pathname + window.location.search + window.location.hash).toBe("/");
      expect(pendingKeys()).toEqual([]);
      expect(storedSession()).toEqual({ sub: "user-1", username: "anna", issuer: AUTHORITY, clientId: "next", refreshToken: "rt-1", idToken: id });
      expect(everythingStored()).not.toContain("at-1");
      expect(window.localStorage.length).toBe(0);
    });

    it("includes the port of the server in the account id", async () => {
      const config = makeConfig();
      config.grommunio!.graphBaseUrl = "https://mail.example.com:8443/";
      expect((await signedIn(config)).session.accountId).toBe("grommunio:mail.example.com:8443:user-1");
    });

    it("goes back to the page the sign-in was asked for", async () => {
      window.history.replaceState(null, "", `/login?redirect=${encodeURIComponent("/mail/inbox?filter=unread#top")}`);
      await signedIn();
      expect(window.location.pathname + window.location.search + window.location.hash).toBe("/mail/inbox?filter=unread#top");
    });

    it.each([
      ["https://evil.example.com/"],
      ["//evil.example.com/"],
      ["/\\evil.example.com"],
      ["javascript:alert(1)"],
      ["/login?redirect=/login"],
    ])("does not follow the return path %s", async target => {
      window.history.replaceState(null, "", `/login?redirect=${encodeURIComponent(target)}`);
      const { session } = await signedIn();
      expect(session.hasSession()).toBe(true);
      expect(window.location.href).toBe(`${ORIGIN}/`);
    });

    it("does not follow a return path that was tampered with in the storage", async () => {
      const request = await leave(create());
      const key = PENDING_PREFIX + request.searchParams.get("state");
      window.sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(window.sessionStorage.getItem(key)!), returnTo: "//evil.example.com/x" }));
      tokenHandler.mockImplementationOnce(() => tokens(1, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      await comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      expect(window.location.href).toBe(`${ORIGIN}/`);
    });

    it("keeps other parameters of the address when the sign-in fails", async () => {
      const { session } = await comeBack("?view=week&code=c&state=unknown&session_state=s&iss=x#frag");
      expect(window.location.pathname + window.location.search + window.location.hash).toBe("/?view=week#frag");
      expect(session.hasSession()).toBe(false);
    });
  });

  describe("hostile sign-in responses", () => {
    it("does not redeem a code that comes with an unknown state", async () => {
      await leave(create());
      const { session } = await comeBack("?code=attacker-code&state=attacker-state");
      expect(tokenHandler).not.toHaveBeenCalled();
      expect(session.hasSession()).toBe(false);
      expect(session.takeSignInError()).toMatchObject({ code: "state_mismatch" });
      expect(session.takeSignInError()).toBeUndefined();
      expect(window.location.search).toBe("");
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
    });

    it("does not redeem a code without any sign-in having been started", async () => {
      const { session } = await comeBack("?code=attacker-code&state=x");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(session.takeSignInError()).toMatchObject({ code: "state_mismatch" });
    });

    it("keeps the running session when a forged response arrives", async () => {
      await signedIn();
      const { session } = await comeBack("?code=attacker-code&state=attacker-state");
      expect(tokenHandler).toHaveBeenCalledTimes(1);
      expect(session.accountId).toBe("grommunio:mail.example.com:user-1");
      expect(storedSession().refreshToken).toBe("rt-1");
    });

    it("does not redeem a replayed response a second time", async () => {
      const request = await leave(create());
      const search = `?code=code-1&state=${request.searchParams.get("state")}`;
      tokenHandler.mockImplementationOnce(() => tokens(1, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      await comeBack(search);
      expect(tokenHandler).toHaveBeenCalledTimes(1);

      const replay = await comeBack(search);
      expect(tokenHandler).toHaveBeenCalledTimes(1);
      expect(replay.session.takeSignInError()).toMatchObject({ code: "state_mismatch" });
      expect(window.location.search).toBe("");
    });

    it("gives a state a single try even when redeeming the code fails", async () => {
      const request = await leave(create());
      const search = `?code=code-1&state=${request.searchParams.get("state")}`;
      tokenHandler.mockImplementationOnce(() => ({ status: 400, body: { error: "invalid_grant", error_description: "Code not valid" } }));
      const first = await comeBack(search);
      expect(first.session.takeSignInError()).toMatchObject({ code: "invalid_grant", message: "Code not valid" });
      expect(first.session.hasSession()).toBe(false);
      expect(pendingKeys()).toEqual([]);
      expect(window.location.search).toBe("");

      await comeBack(search);
      expect(tokenHandler).toHaveBeenCalledTimes(1);
    });

    it("refuses a response to a sign-in that was started too long ago", async () => {
      const request = await leave(create());
      const key = PENDING_PREFIX + request.searchParams.get("state");
      window.sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(window.sessionStorage.getItem(key)!), created: Date.now() - 2 * 3600 * 1000 }));
      const { session } = await comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      expect(tokenHandler).not.toHaveBeenCalled();
      expect(session.takeSignInError()).toMatchObject({ code: "state_expired" });
    });

    it.each([
      ["a foreign nonce", { nonce: "someone-elses" }],
      ["no nonce", { nonce: undefined }],
      ["another issuer", { iss: "https://evil.example.com/realms/demo" }],
      ["another audience", { aud: "other-client" }],
      ["an expiry in the past", { exp: 1000 }],
      ["no subject", { sub: undefined }],
    ])("drops the tokens when the ID token has %s", async (_name, claims) => {
      const request = await leave(create());
      tokenHandler.mockImplementationOnce(() => tokens(1, { id_token: idToken({ nonce: request.searchParams.get("nonce"), ...claims }) }));
      const { session } = await comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      expect(session.takeSignInError()).toMatchObject({ code: "invalid_id_token" });
      expect(session.hasSession()).toBe(false);
      expect(session.accountId).toBeUndefined();
      expect(storedSession()).toBeNull();
      expect(everythingStored()).not.toContain("rt-1");
      expect(window.location.search).toBe("");
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
    });

    it("drops the tokens when no ID token comes with them", async () => {
      const request = await leave(create());
      tokenHandler.mockImplementationOnce(() => tokens(1));
      const { session } = await comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      expect(session.takeSignInError()).toMatchObject({ code: "invalid_response" });
      expect(session.hasSession()).toBe(false);
      expect(storedSession()).toBeNull();
    });

    it("does not redeem a code that names another issuer", async () => {
      const request = await leave(create());
      const { session } = await comeBack(`?code=code-1&state=${request.searchParams.get("state")}&iss=${encodeURIComponent("https://evil.example.com")}`);
      expect(tokenHandler).not.toHaveBeenCalled();
      expect(session.takeSignInError()).toMatchObject({ code: "issuer_mismatch" });
      expect(window.location.search).toBe("");
    });

    it("does not redeem a code without issuer when the provider announced one", async () => {
      discoveryDoc = discovery({ authorization_response_iss_parameter_supported: true });
      const request = await leave(create());
      const { session } = await comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      expect(tokenHandler).not.toHaveBeenCalled();
      expect(session.takeSignInError()).toMatchObject({ code: "issuer_mismatch" });
    });

    it("reports a refused sign-in and treats a denied one as cancelled", async () => {
      let request = await leave(create());
      let back = await comeBack(`?error=access_denied&state=${request.searchParams.get("state")}`);
      expect(isSignInCancelled(back.session.takeSignInError())).toBe(true);
      expect(window.location.search).toBe("");

      request = await leave(create());
      back = await comeBack(`?error=invalid_scope&error_description=Unknown+scope&state=${request.searchParams.get("state")}`);
      expect(back.session.takeSignInError()).toMatchObject({ code: "invalid_scope", message: "Unknown scope" });
      expect(tokenHandler).not.toHaveBeenCalled();
      expect(pendingKeys()).toHaveLength(0);
    });

    it.each([
      ["names another issuer", { issuer: "https://evil.example.com/realms/demo" }],
      ["has the token endpoint on another origin", { token_endpoint: "https://evil.example.com/token" }],
      ["has the sign-in page on another origin", { authorization_endpoint: "https://evil.example.com/auth" }],
      ["has the sign-out page on another origin", { end_session_endpoint: "https://evil.example.com/logout" }],
      ["has an http token endpoint", { token_endpoint: `${AUTHORITY.replace("https:", "http:")}/protocol/openid-connect/token` }],
      ["has an http sign-in page", { authorization_endpoint: `${AUTHORITY.replace("https:", "http:")}/protocol/openid-connect/auth` }],
    ])("does not start a sign-in when the discovery document %s", async (_name, change) => {
      discoveryDoc = discovery(change);
      const { session, navigate } = create();
      await expect(session.signIn()).rejects.toMatchObject({ name: "OidcError" });
      expect(navigate).not.toHaveBeenCalled();
      expect(pendingKeys()).toEqual([]);
    });

    it("does not redeem a code when the discovery document turned hostile meanwhile", async () => {
      const request = await leave(create());
      discoveryDoc = discovery({ token_endpoint: "https://evil.example.com/token" });
      const { session } = await comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      expect(fetchMock.mock.calls.map(([url]) => String(url)).filter(url => !url.startsWith(AUTHORITY))).toEqual([]);
      expect(tokenHandler).not.toHaveBeenCalled();
      expect(session.takeSignInError()).toMatchObject({ code: "invalid_configuration" });
      expect(session.hasSession()).toBe(false);
    });

    it("does not use an http authority", async () => {
      const config = makeConfig();
      config.grommunio!.authority = "http://id.example.com/realms/demo";
      const { session, navigate } = create(config);
      await expect(session.signIn()).rejects.toMatchObject({ code: "invalid_configuration" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    });

    it("asks the discovery again after a failure", async () => {
      discoveryFails = true;
      const ctx = create();
      await expect(ctx.session.signIn()).rejects.toBeInstanceOf(TypeError);
      discoveryFails = false;
      expect((await leave(ctx)).searchParams.get("client_id")).toBe("next");
    });
  });

  describe("kept session", () => {
    it("comes back after a reload with the refresh token of the tab", async () => {
      await signedIn();
      window.history.replaceState(null, "", "/mail");
      const { session } = create();
      expect(session.hasSession()).toBe(false);
      await session.init();
      expect(session.hasSession()).toBe(true);
      expect(session.accountId).toBe("grommunio:mail.example.com:user-1");
      expect(tokenHandler).toHaveBeenCalledTimes(1);

      tokenHandler.mockImplementationOnce(() => tokens(2));
      expect(await session.getAccessToken()).toBe("at-2");
      expect(tokenCalls()[1]).toEqual({ grant_type: "refresh_token", client_id: "next", refresh_token: "rt-1" });
      expect(storedSession().refreshToken).toBe("rt-2");
      expect(everythingStored()).not.toContain("at-2");
      expect(window.location.pathname).toBe("/mail");
    });

    it("keeps the refresh token when the provider does not rotate it", async () => {
      await signedIn();
      const { session } = create();
      await session.init();
      tokenHandler.mockImplementationOnce(() => tokens(2, { refresh_token: undefined }));
      expect(await session.getAccessToken()).toBe("at-2");
      expect(storedSession().refreshToken).toBe("rt-1");
    });

    it.each([
      ["another identity provider", { issuer: "https://other.example.com/realms/demo" }],
      ["another client", { clientId: "other" }],
      ["nobody", { sub: "" }],
    ])("ignores a session that was kept for %s", async (_name, change) => {
      await signedIn();
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...storedSession(), ...change }));
      const { session } = create();
      await session.init();
      expect(session.hasSession()).toBe(false);
      expect(storedSession()).toBeNull();
    });

    it("ignores a session entry that cannot be read", async () => {
      window.sessionStorage.setItem(SESSION_KEY, "{not json");
      const { session } = create();
      await session.init();
      expect(session.hasSession()).toBe(false);
    });

    it("has no session after a reload when no refresh token was issued", async () => {
      const first = await signedIn(makeConfig(), true, { refresh_token: undefined });
      expect(first.session.hasSession()).toBe(true);
      expect(await first.session.getAccessToken()).toBe("at-1");
      const { session } = create();
      await session.init();
      expect(session.hasSession()).toBe(false);
    });
  });

  // GET /me answered 401 although the identity provider signed the account in
  describe("account the server refused", () => {
    it("drops the tokens and keeps what the sign-out needs", async () => {
      const { session } = await signedIn(makeConfig(), false);
      const id = storedSession().idToken;
      expect(session.released).toBe(false);
      session.release(true);
      expect(session.released).toBe(true);
      expect(session.hasSession()).toBe(false);
      expect(storedSession()).toMatchObject({ sub: "user-1", idToken: id, released: true });
      expect(storedSession().refreshToken).toBeUndefined();
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      // Nothing was asked of the identity provider with the old refresh token
      expect(tokenHandler).toHaveBeenCalledTimes(1);
    });

    it("makes the identity provider ask at the next sign-in, also after a reload", async () => {
      const first = await signedIn();
      expect((await leave(first)).searchParams.has("prompt")).toBe(false);
      first.session.release(true);
      expect((await leave(first)).searchParams.get("prompt")).toBe("login");

      const reloaded = create();
      await reloaded.session.init();
      expect(reloaded.session.hasSession()).toBe(false);
      expect(reloaded.session.released).toBe(true);
      expect((await leave(reloaded)).searchParams.get("prompt")).toBe("login");
    });

    it("can still be signed out at the identity provider", async () => {
      const { session, navigate } = await signedIn();
      const id = storedSession().idToken;
      session.release(true);
      void session.signOut(() => undefined);
      await until(() => navigate.mock.calls.length > 0);
      expect(new URL(navigate.mock.calls[0][0]).searchParams.get("id_token_hint")).toBe(id);
      expect(storedSession()).toBeNull();
      expect(session.released).toBe(false);
    });

    it("is forgotten once somebody signed in", async () => {
      const first = await signedIn();
      first.session.release(true);
      const request = await leave(first);
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ sub: "user-2", nonce: request.searchParams.get("nonce") }) }));
      const back = await comeBack(`?code=code-2&state=${request.searchParams.get("state")}`);
      const { session } = back;
      expect(session.hasSession()).toBe(true);
      expect(session.released).toBe(false);
      expect(session.accountId).toBe("grommunio:mail.example.com:user-2");
      expect(storedSession().released).toBeUndefined();
      expect((await leave(back)).searchParams.has("prompt")).toBe(false);
    });

    it("keeps a session that nothing refused", async () => {
      const first = await signedIn();
      const refreshToken = storedSession().refreshToken;
      first.session.release();
      expect(first.session.released).toBe(false);
      expect(first.session.hasSession()).toBe(true);
      expect(storedSession().refreshToken).toBe(refreshToken);
      expect(storedSession().released).toBeUndefined();
      expect((await leave(first)).searchParams.has("prompt")).toBe(false);
    });

    it("has nothing to release while nobody is signed in", () => {
      const { session } = create();
      session.release(true);
      expect(session.released).toBe(false);
      expect(storedSession()).toBeNull();
    });
  });

  describe("renewal", () => {
    const TIMERS = { toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const };
    const fakeTimers = () => vi.useFakeTimers({ toFake: [...TIMERS.toFake] });

    it("hands out the token in memory while it is valid", async () => {
      fakeTimers();
      const { session } = await signedIn();
      vi.setSystemTime(Date.now() + 200 * 1000);
      expect(await session.getAccessToken()).toBe("at-1");
      expect(tokenHandler).toHaveBeenCalledTimes(1);
    });

    it("renews ahead of the expiry without a request asking for it", async () => {
      fakeTimers();
      const { session } = await signedIn();
      tokenHandler.mockImplementationOnce(() => tokens(2));
      await vi.advanceTimersByTimeAsync(239 * 1000);
      expect(tokenHandler).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2 * 1000);
      await until(() => storedSession().refreshToken === "rt-2");
      expect(tokenCalls()[1]).toMatchObject({ grant_type: "refresh_token", refresh_token: "rt-1" });
      expect(await session.getAccessToken()).toBe("at-2");
      expect(tokenHandler).toHaveBeenCalledTimes(2);

      tokenHandler.mockImplementationOnce(() => tokens(3));
      await vi.advanceTimersByTimeAsync(241 * 1000);
      await until(() => storedSession().refreshToken === "rt-3");
      expect(await session.getAccessToken()).toBe("at-3");
    });

    it("renews a short-lived token before it expires as well", async () => {
      fakeTimers();
      const { session } = await signedIn(makeConfig(), true, { expires_in: 20 });
      tokenHandler.mockImplementationOnce(() => tokens(2));
      await vi.advanceTimersByTimeAsync(11 * 1000);
      await until(() => tokenHandler.mock.calls.length === 2);
      expect(await session.getAccessToken()).toBe("at-2");
    });

    it("renews on demand when the timer did not run, with one request for all", async () => {
      fakeTimers();
      const { session, events } = await signedIn();
      vi.setSystemTime(Date.now() + 280 * 1000);
      let release: (reply: Reply) => void = () => undefined;
      tokenHandler.mockImplementationOnce(() => new Promise<Reply>(resolve => { release = resolve; }));
      const waiting = Promise.all([session.getAccessToken(), session.getAccessToken(), session.getAccessToken()]);
      await until(() => tokenHandler.mock.calls.length === 2);
      await settle();
      const late = session.getAccessToken();
      await settle();
      expect(tokenHandler).toHaveBeenCalledTimes(2);
      release(tokens(2));
      expect(await waiting).toEqual(["at-2", "at-2", "at-2"]);
      expect(await late).toBe("at-2");
      expect(tokenHandler).toHaveBeenCalledTimes(2);
      expect(events.onInteractionRequired).not.toHaveBeenCalled();
    });

    it("shares the renewal between the timer and a request", async () => {
      fakeTimers();
      const { session } = await signedIn();
      let release: (reply: Reply) => void = () => undefined;
      tokenHandler.mockImplementationOnce(() => new Promise<Reply>(resolve => { release = resolve; }));
      await vi.advanceTimersByTimeAsync(241 * 1000);
      await until(() => tokenHandler.mock.calls.length === 2);
      vi.setSystemTime(Date.now() + 40 * 1000);
      const token = session.getAccessToken();
      await settle();
      release(tokens(2));
      expect(await token).toBe("at-2");
      expect(tokenHandler).toHaveBeenCalledTimes(2);
    });

    describe("with other windows of the session", () => {
      // A popout: it starts with a copy of the session storage
      async function popout() {
        const ctx = create();
        await ctx.session.init();
        return ctx;
      }

      it("takes over the refresh token a popout got for the shared one", async () => {
        hub = new Hub();
        const main = await signedIn();
        const other = await popout();
        tokenHandler.mockImplementationOnce(() => tokens(2));
        expect(await other.session.getAccessToken()).toBe("at-2");
        expect(tokenCalls()[1]).toMatchObject({ refresh_token: "rt-1" });
        await settle();

        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 600 * 1000);
        tokenHandler.mockImplementation(params => params.get("refresh_token") === "rt-2" ? tokens(3) : { status: 400, body: { error: "invalid_grant" } });
        expect(await main.session.getAccessToken()).toBe("at-3");
        expect(tokenHandler).toHaveBeenCalledTimes(3);
        await settle();
        // And back: the popout must not redeem the one that was just used up
        tokenHandler.mockImplementation(params => params.get("refresh_token") === "rt-3" ? tokens(4) : { status: 400, body: { error: "invalid_grant" } });
        expect(await other.session.getAccessToken()).toBe("at-4");
      });

      it("asks the other windows for a newer token before it gives up", async () => {
        hub = new Hub();
        const main = await signedIn();
        const other = await popout();
        // The main window hears nothing of this renewal
        hub.muted = true;
        tokenHandler.mockImplementationOnce(() => tokens(2));
        expect(await other.session.getAccessToken()).toBe("at-2");
        await settle();
        hub.muted = false;

        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 600 * 1000);
        tokenHandler.mockImplementation(params => params.get("refresh_token") === "rt-2" ? tokens(3) : { status: 400, body: { error: "invalid_grant" } });
        expect(await main.session.getAccessToken()).toBe("at-3");
        expect(tokenCalls().map(call => call.refresh_token).slice(1)).toEqual(["rt-1", "rt-1", "rt-2"]);
        expect(main.events.onInteractionRequired).not.toHaveBeenCalled();
      });

      it("keeps the sign-in of the same user in another tab apart", async () => {
        hub = new Hub();
        const first = await signedIn();
        window.sessionStorage.clear();
        const request = await leave(create());
        tokenHandler.mockImplementationOnce(() => tokens("b1", { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
        const second = await comeBack(`?code=code-2&state=${request.searchParams.get("state")}`);

        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 600 * 1000);
        tokenHandler.mockImplementationOnce(() => tokens("b2"));
        expect(await second.session.getAccessToken()).toBe("at-b2");
        await settle();
        tokenHandler.mockImplementationOnce(() => tokens(2));
        expect(await first.session.getAccessToken()).toBe("at-2");
        expect(tokenCalls()[3]).toMatchObject({ refresh_token: "rt-1" });
      });

      it("gives up when no window holds a newer token", async () => {
        hub = new Hub();
        const main = await signedIn(makeConfig(), false);
        await popout();
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 600 * 1000);
        await expect(main.session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
        expect(tokenHandler).toHaveBeenCalledTimes(2);
        expect(main.session.hasSession()).toBe(false);
      });
    });

    it("fails with SignInRequired when the refresh token is refused and nobody can be asked", async () => {
      fakeTimers();
      const { session, events } = await signedIn(makeConfig(), false);
      vi.setSystemTime(Date.now() + 600 * 1000);
      tokenHandler.mockImplementationOnce(() => ({ status: 400, body: { error: "invalid_grant", error_description: "Session not active" } }));
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED, message: "Session not active" });
      expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);
      expect(storedSession().refreshToken).toBeUndefined();
      expect(everythingStored()).not.toContain("rt-1");
      expect(session.hasSession()).toBe(false);

      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(tokenHandler).toHaveBeenCalledTimes(2);
    });

    it("keeps serving the valid token when the renewal ahead of time is refused, then asks to sign in", async () => {
      fakeTimers();
      const { session, events } = await signedIn(makeConfig(), false);
      await vi.advanceTimersByTimeAsync(241 * 1000);
      await until(() => tokenHandler.mock.calls.length === 2);
      await settle();
      expect(events.onInteractionRequired).not.toHaveBeenCalled();
      expect(await session.getAccessToken()).toBe("at-1");
      vi.setSystemTime(Date.now() + 60 * 1000);
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(tokenHandler).toHaveBeenCalledTimes(2);
    });

    it("fails with SignInRequired when the token expired and there is nothing to renew it with", async () => {
      fakeTimers();
      const { session, events } = await signedIn(makeConfig(), false, { refresh_token: undefined });
      vi.setSystemTime(Date.now() + 600 * 1000);
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);
      expect(tokenHandler).toHaveBeenCalledTimes(1);
    });

    it("does not give the session up when the identity provider is out of reach", async () => {
      fakeTimers();
      const { session, events } = await signedIn();
      vi.setSystemTime(Date.now() + 600 * 1000);
      tokenHandler.mockImplementationOnce(() => { throw new TypeError("Failed to fetch"); });
      await expect(session.getAccessToken()).rejects.toBeInstanceOf(TypeError);
      tokenHandler.mockImplementationOnce(() => ({ status: 503, body: undefined }));
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: "OidcError", rejected: false });
      expect(events.onInteractionRequired).not.toHaveBeenCalled();
      expect(storedSession().refreshToken).toBe("rt-1");
      expect(session.hasSession()).toBe(true);

      tokenHandler.mockImplementationOnce(() => tokens(2));
      expect(await session.getAccessToken()).toBe("at-2");
    });

    it("ends the session when the renewal answers for another user", async () => {
      fakeTimers();
      const { session, events } = await signedIn(makeConfig(), false);
      vi.setSystemTime(Date.now() + 600 * 1000);
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ sub: "user-2" }) }));
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);
      expect(everythingStored()).not.toContain("rt-2");
      expect(everythingStored()).not.toContain("rt-1");
    });

    it("keeps the session when the clock of the device runs ahead of the ID token", async () => {
      fakeTimers();
      const { session, events } = await signedIn(makeConfig(), false);
      const issued = Math.floor(Date.now() / 1000);
      vi.setSystemTime(Date.now() + 600 * 1000);
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ iat: issued, exp: issued + 300 }) }));
      expect(await session.getAccessToken()).toBe("at-2");
      expect(events.onInteractionRequired).not.toHaveBeenCalled();
      expect(everythingStored()).toContain("rt-2");
    });

    it("takes the new ID token of a renewal for the sign-out", async () => {
      fakeTimers();
      const { session } = await signedIn();
      vi.setSystemTime(Date.now() + 600 * 1000);
      const renewed = idToken({ auth_time: 1 });
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: renewed }));
      await session.getAccessToken();
      expect(storedSession().idToken).toBe(renewed);
    });
  });

  describe("signing in again", () => {
    async function expired(canAsk = true) {
      const ctx = await signedIn(makeConfig(), canAsk);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 600 * 1000);
      return ctx;
    }

    it("lets every request wait for the popup and then go on with the new token", async () => {
      const { session, events, popups } = await expired();
      const requests = Promise.all([session.getAccessToken(), session.getAccessToken()]);
      await until(() => events.onInteractionRequired.mock.calls.length > 0);
      expect(events.onInteractionRequired).toHaveBeenCalledTimes(1);

      const again = session.signInAgain();
      expect(popups).toHaveLength(1);
      expect(popups[0].name.startsWith(GROMMUNIO_AUTH_WINDOW_PREFIX)).toBe(true);
      const request = await popups[0].request();
      expect(request.searchParams.get("login_hint")).toBe("anna");
      expect(request.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/`);
      const state = request.searchParams.get("state")!;
      expect(JSON.parse(window.sessionStorage.getItem(PENDING_PREFIX + state)!).mode).toBe("popup");
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      vi.useRealTimers();
      popups[0].comeBack(`?code=code-2&state=${state}`);
      await again;

      expect(await requests).toEqual(["at-2", "at-2"]);
      expect(popups[0].close).toHaveBeenCalled();
      expect(pendingKeys()).toEqual([]);
      expect(storedSession().refreshToken).toBe("rt-2");
      expect(tokenCalls().at(-1)).toMatchObject({ grant_type: "authorization_code", code: "code-2", redirect_uri: `${ORIGIN}/` });
      expect(events.onAccountGone).not.toHaveBeenCalled();
    });

    it("leaves the page when the popup is blocked", async () => {
      window.history.replaceState(null, "", "/mail/inbox?x=1");
      const ctx = await signedIn();
      window.history.replaceState(null, "", "/calendar/week?x=1");
      ctx.blockPopups();
      void ctx.session.signInAgain();
      await until(() => ctx.navigate.mock.calls.length > 0);
      const request = new URL(ctx.navigate.mock.calls[0][0]);
      expect(request.searchParams.get("login_hint")).toBe("anna");
      expect(request.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/`);
      expect(JSON.parse(window.sessionStorage.getItem(PENDING_PREFIX + request.searchParams.get("state"))!))
        .toMatchObject({ mode: "redirect", returnTo: "/calendar/week?x=1" });
    });

    it("reports a closed popup as cancelled and keeps the requests waiting", async () => {
      const { session, events, popups } = await expired();
      const request = outcome(session.getAccessToken());
      await until(() => events.onInteractionRequired.mock.calls.length > 0);
      vi.useRealTimers();
      const again = outcome(session.signInAgain());
      await popups[0].request();
      popups[0].closed = true;
      expect(isSignInCancelled((await again as { error: unknown }).error)).toBe(true);
      expect(pendingKeys()).toEqual([]);
      await settle();
      let done = false;
      void request.then(() => { done = true; });
      await settle();
      expect(done).toBe(false);
    });

    it("refuses a popup that comes back with a foreign state", async () => {
      const { session, popups } = await signedIn();
      const again = outcome(session.signInAgain());
      await popups[0].request();
      popups[0].comeBack("?code=attacker-code&state=attacker-state");
      expect((await again as { error: unknown }).error).toMatchObject({ code: "state_mismatch" });
      expect(tokenHandler).toHaveBeenCalledTimes(1);
      expect(popups[0].close).toHaveBeenCalled();
      expect(pendingKeys()).toEqual([]);
    });

    it("ignores the popup while it shows the page of the identity provider", async () => {
      const { session, popups } = await signedIn();
      const again = outcome(session.signInAgain());
      const request = await popups[0].request();
      Object.defineProperty(popups[0].location, "origin", { configurable: true, get: () => { throw new DOMException("cross-origin", "SecurityError"); } });
      await new Promise(resolve => setTimeout(resolve, 250));
      Object.defineProperty(popups[0].location, "origin", { configurable: true, value: ORIGIN });
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      popups[0].location.search = `?code=code-2&state=${request.searchParams.get("state")}`;
      expect(await again).toEqual({ value: undefined });
      expect(await session.getAccessToken()).toBe("at-2");
    });

    it("gives the page up when somebody else signs in", async () => {
      const { session, events, popups } = await expired();
      const changed = vi.fn();
      session.subscribe(changed);
      const request = outcome(session.getAccessToken());
      await until(() => events.onInteractionRequired.mock.calls.length > 0);
      vi.useRealTimers();
      const again = session.signInAgain();
      const auth = await popups[0].request();
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ sub: "user-2", preferred_username: "ben", nonce: auth.searchParams.get("nonce") }) }));
      popups[0].comeBack(`?code=code-2&state=${auth.searchParams.get("state")}`);
      await again;
      expect(events.onAccountGone).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(session.accountId).toBe("grommunio:mail.example.com:user-2");
      let done = false;
      void request.then(() => { done = true; });
      await settle();
      expect(done).toBe(false);
    });

    it("signs in through a popup when the deployment asks for it, on the blank page", async () => {
      const config = makeConfig({ interactionType: "popup", silentRedirectUri: `${ORIGIN}/blank.html` });
      const { session, popups, navigate } = create(config);
      await session.init();
      const done = session.signIn();
      const request = await popups[0].request();
      expect(request.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/blank.html`);
      expect(request.searchParams.has("login_hint")).toBe(false);
      tokenHandler.mockImplementationOnce(() => tokens(1, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      popups[0].comeBack(`?code=code-1&state=${request.searchParams.get("state")}`);
      await done;
      expect(tokenCalls()[0]).toMatchObject({ code: "code-1", redirect_uri: `${ORIGIN}/blank.html` });
      expect(session.hasSession()).toBe(true);
      expect(await session.getAccessToken()).toBe("at-1");
      expect(navigate).not.toHaveBeenCalled();
    });

    it("leaves the response in a popup to the window that opened it", async () => {
      const { session, popups } = await signedIn();
      void session.signInAgain().catch(() => undefined);
      const request = await popups[0].request();
      const search = `?code=code-2&state=${request.searchParams.get("state")}`;
      const inside = await comeBack(search);
      expect(tokenHandler).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe(search);
      expect(inside.session.takeSignInError()).toBeUndefined();
      popups[0].closed = true;
      await settle();
    });
  });

  describe("sign-out", () => {
    it("ends the session at the identity provider and clears the device first", async () => {
      const { session, navigate } = await signedIn(makeConfig({ redirectUri: `${ORIGIN}/app/` }));
      const id = storedSession().idToken;
      const clear = vi.fn(() => {
        expect(storedSession()).toBeNull();
        expect(session.hasSession()).toBe(false);
        expect(navigate).not.toHaveBeenCalled();
      });
      void session.signOut(clear);
      await until(() => navigate.mock.calls.length > 0);
      expect(clear).toHaveBeenCalledTimes(1);
      const url = new URL(navigate.mock.calls[0][0]);
      expect(url.origin + url.pathname).toBe(discoveryDoc.end_session_endpoint);
      expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: "next", post_logout_redirect_uri: `${ORIGIN}/app/`, id_token_hint: id });
      expect(window.sessionStorage.length).toBe(0);
      expect(window.localStorage.length).toBe(0);
      expect(session.accountId).toBeUndefined();
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(tokenHandler).toHaveBeenCalledTimes(1);
    });

    it("does not resolve, so nothing runs after the page was left", async () => {
      const { session, navigate } = await signedIn();
      let resolved = false;
      void session.signOut(() => undefined).then(() => { resolved = true; });
      await until(() => navigate.mock.calls.length > 0);
      await settle();
      expect(resolved).toBe(false);
    });

    it("signs out after a reload with the kept ID token", async () => {
      await signedIn();
      const id = storedSession().idToken;
      const { session, navigate } = create();
      await session.init();
      void session.signOut(() => undefined);
      await until(() => navigate.mock.calls.length > 0);
      expect(new URL(navigate.mock.calls[0][0]).searchParams.get("id_token_hint")).toBe(id);
    });

    it("goes to the start page when the identity provider offers no sign-out", async () => {
      discoveryDoc = discovery({ end_session_endpoint: undefined });
      const { session, navigate } = await signedIn();
      const clear = vi.fn();
      void session.signOut(clear);
      await until(() => navigate.mock.calls.length > 0);
      expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/`);
      expect(clear).toHaveBeenCalled();
      expect(storedSession()).toBeNull();
    });

    it("asks for the user again after a sign-out the identity provider did not see", async () => {
      discoveryDoc = discovery({ end_session_endpoint: undefined });
      const { session, navigate } = await signedIn();
      void session.signOut(() => undefined);
      await until(() => navigate.mock.calls.length > 0);
      expect(window.localStorage.getItem(ASK_LOGIN_KEY)).not.toBeNull();
      // Its own session would hand the mailbox of the user who left to the next one
      const request = await leave(create());
      expect(request.searchParams.get("prompt")).toBe("login");

      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      const back = await comeBack(`?code=code-2&state=${request.searchParams.get("state")}`);
      expect(back.session.hasSession()).toBe(true);
      expect(window.localStorage.getItem(ASK_LOGIN_KEY)).toBeNull();
    });

    it("leaves the next sign-in alone when the identity provider ended its session", async () => {
      const { session, navigate } = await signedIn();
      void session.signOut(() => undefined);
      await until(() => navigate.mock.calls.length > 0);
      expect((await leave(create())).searchParams.has("prompt")).toBe(false);
    });

    it("stays signed in when the identity provider cannot be reached", async () => {
      await signedIn();
      const { session, navigate } = create();
      await session.init();
      discoveryFails = true;
      const clear = vi.fn();
      await expect(session.signOut(clear)).rejects.toBeInstanceOf(TypeError);
      expect(clear).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(session.hasSession()).toBe(true);
      expect(storedSession().refreshToken).toBe("rt-1");
    });

    it("drops the answer of a renewal that was under way", async () => {
      const { session, navigate } = await signedIn();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 600 * 1000);
      let release: (reply: Reply) => void = () => undefined;
      tokenHandler.mockImplementationOnce(() => new Promise<Reply>(resolve => { release = resolve; }));
      const request = outcome(session.getAccessToken());
      await until(() => tokenHandler.mock.calls.length === 2);
      void session.signOut(() => undefined);
      await until(() => navigate.mock.calls.length > 0);
      release(tokens(2));
      expect((await request as { error: unknown }).error).toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(session.hasSession()).toBe(false);
      expect(everythingStored()).not.toContain("rt-2");
    });
  });

  describe("other tabs", () => {
    const signedOutElsewhere = (id?: string) => window.dispatchEvent(new StorageEvent("storage", {
      key: SIGN_OUT_KEY, newValue: JSON.stringify({ id, at: Date.now() }), storageArea: window.localStorage,
    }));

    it("tells the other tabs about the sign-out and leaves nothing behind", async () => {
      const { session, navigate } = await signedIn();
      const written: (string | null)[] = [];
      const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
        if (this === window.localStorage) written.push(key, value);
      });
      void session.signOut(() => undefined);
      await until(() => navigate.mock.calls.length > 0);
      setItem.mockRestore();
      expect(written[0]).toBe(SIGN_OUT_KEY);
      expect(JSON.parse(written[1]!).id).toBe("grommunio:mail.example.com:user-1");
      expect(written.join(" ")).not.toMatch(/rt-1|at-1/);
      expect(window.localStorage.getItem(SIGN_OUT_KEY)).toBeNull();
    });

    it("drops the session when the account signs out in another tab", async () => {
      const { session, events } = await signedIn();
      const changed = vi.fn();
      const unsubscribe = session.subscribe(changed);
      signedOutElsewhere("grommunio:mail.example.com:user-1");
      expect(changed).toHaveBeenCalledTimes(1);
      expect(events.onAccountGone).toHaveBeenCalledTimes(1);
      expect(session.hasSession()).toBe(false);
      expect(session.accountId).toBeUndefined();
      expect(storedSession()).toBeNull();
      await expect(session.getAccessToken()).rejects.toMatchObject({ name: SIGN_IN_REQUIRED });
      expect(events.onInteractionRequired).not.toHaveBeenCalled();
      expect(tokenHandler).toHaveBeenCalledTimes(1);

      unsubscribe();
      signedOutElsewhere("grommunio:mail.example.com:user-1");
      expect(changed).toHaveBeenCalledTimes(1);
    });

    it("stays signed in when another account signs out or another key changes", async () => {
      const { session, events } = await signedIn();
      const changed = vi.fn();
      session.subscribe(changed);
      signedOutElsewhere("grommunio:mail.example.com:user-2");
      signedOutElsewhere("grommunio:other.example.com:user-1");
      window.dispatchEvent(new StorageEvent("storage", { key: SIGN_OUT_KEY, newValue: null }));
      window.dispatchEvent(new StorageEvent("storage", { key: "mail.prefs", newValue: "{}" }));
      expect(changed).not.toHaveBeenCalled();
      expect(events.onAccountGone).not.toHaveBeenCalled();
      expect(session.hasSession()).toBe(true);
      expect(await session.getAccessToken()).toBe("at-1");
    });

    it("takes a sign-out without an account for its own", async () => {
      const { session } = await signedIn();
      window.dispatchEvent(new StorageEvent("storage", { key: SIGN_OUT_KEY, newValue: "garbage" }));
      expect(session.hasSession()).toBe(false);
    });

    it("can sign in again after the other tab signed out", async () => {
      const ctx = await signedIn();
      signedOutElsewhere("grommunio:mail.example.com:user-1");
      const request = await leave(ctx);
      tokenHandler.mockImplementationOnce(() => tokens(2, { id_token: idToken({ nonce: request.searchParams.get("nonce") }) }));
      const { session, events } = await comeBack(`?code=code-2&state=${request.searchParams.get("state")}`);
      expect(await session.getAccessToken()).toBe("at-2");
      expect(events.onAccountGone).not.toHaveBeenCalled();
    });
  });
});
