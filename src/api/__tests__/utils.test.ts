import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@microsoft/microsoft-graph-client";
import { ensureClient, graphBaseOrigin, graphClient, initGraphClient, isGraphLink, resetGraphClient } from "../utils";
import { setCurrentSession } from "../../auth/session";
import type { SessionProvider } from "../../auth/types";

const session = (graphBaseUrl: string, graphVersion = "v1.0") =>
  ({ graphBaseUrl, graphVersion, getAccessToken: async () => "token" }) as unknown as SessionProvider;

function stubFetch() {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  resetGraphClient();
  setCurrentSession(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("initGraphClient", () => {
  it("takes the server and the version from the session", () => {
    const init = vi.spyOn(Client, "initWithMiddleware");
    initGraphClient(session("https://mail.example.com:8443/", "beta"));
    const options = init.mock.calls[0][0];
    expect(options.baseUrl).toBe("https://mail.example.com:8443/");
    expect(options.defaultVersion).toBe("beta");
    expect([...options.customHosts!]).toEqual(["mail.example.com"]);
  });

  it("sends the token to the server of the session", async () => {
    const fetch = stubFetch();
    await initGraphClient(session("https://mail.example.com/")).api("/me").get();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://mail.example.com/v1.0/me");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer token");
  });

  it("sends the token to a server with a non-ASCII name", async () => {
    const fetch = stubFetch();
    await initGraphClient(session("https://m\u00e4il.example/")).api("/me").get();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://xn--mil-qla.example/v1.0/me");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer token");
  });

  it("keeps the token from any other server", async () => {
    const fetch = stubFetch();
    await initGraphClient(session("https://mail.example.com/")).api("https://evil.example.net/v1.0/me").get();
    expect(new Headers(fetch.mock.calls[0][1].headers).has("Authorization")).toBe(false);
  });

  it("replaces the client of another backend", () => {
    const first = initGraphClient(session("https://graph.microsoft.com/"));
    const second = initGraphClient(session("https://mail.example.com/"));
    expect(second).not.toBe(first);
    expect(graphClient).toBe(second);
    expect(graphBaseOrigin()).toBe("https://mail.example.com");
  });
});

describe("ensureClient", () => {
  it("keeps the client there is", () => {
    const client = initGraphClient(session("https://mail.example.com/"));
    expect(ensureClient(session("https://other.example.com/"))).toBe(client);
  });

  it("falls back to the current session", () => {
    expect(() => ensureClient()).toThrow();
    setCurrentSession(session("https://mail.example.com/"));
    ensureClient({ getAccessToken: async () => "token" });
    expect(graphBaseOrigin()).toBe("https://mail.example.com");
  });
});

describe("graphBaseOrigin", () => {
  it("is unknown without a client", () => {
    expect(graphBaseOrigin()).toBeUndefined();
    expect(isGraphLink("https://graph.microsoft.com/v1.0/me/messages?$skip=10")).toBe(false);
    initGraphClient(session("https://graph.microsoft.com/"));
    resetGraphClient();
    expect(graphBaseOrigin()).toBeUndefined();
  });

  it("is the origin of the base address, not just its host", () => {
    initGraphClient(session("https://mail.example.com:8443/graph/"));
    expect(graphBaseOrigin()).toBe("https://mail.example.com:8443");
    expect(isGraphLink("https://mail.example.com:8443/v1.0/me/messages?$skip=10")).toBe(true);
    expect(isGraphLink("https://mail.example.com/v1.0/me/messages?$skip=10")).toBe(false);
    expect(isGraphLink("http://mail.example.com:8443/v1.0/me")).toBe(false);
    expect(isGraphLink("https://graph.microsoft.com/v1.0/me")).toBe(false);
    expect(isGraphLink("https://mail.example.com:8443@evil.example.net/v1.0/me")).toBe(false);
    expect(isGraphLink("/v1.0/me")).toBe(false);
    expect(isGraphLink("")).toBe(false);
  });
});
