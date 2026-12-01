import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { DEFAULT_GROMMUNIO_SCOPES, DEFAULT_SCOPES, resolveConfig, validateConfig } from "../config";

const flat = {
  appId: "11111111-2222-3333-4444-555555555555",
  authority: "https://login.microsoftonline.com/common",
  redirectUri: "http://localhost:3000",
  graphBaseUrl: "https://graph.microsoft.com/",
  graphVersion: "v1.0",
  interactionType: "redirect",
};

const grommunio = {
  authority: "https://mail.example.com/auth/realms/grommunio",
  clientId: "grommunio-next",
};

describe("resolveConfig", () => {
  it("reads a flat config as the Microsoft backend", () => {
    expect(resolveConfig(flat)).toEqual({ ...flat, backends: ["microsoft"], scopes: DEFAULT_SCOPES });
  });

  it("uses the defaults without a config", () => {
    for (const json of [undefined, null, [], "x"]) {
      const config = resolveConfig(json);
      expect(config.backends).toEqual(["microsoft"]);
      expect(config.appId).toBe("");
      expect(config.graphBaseUrl).toBe("https://graph.microsoft.com/");
      expect(config.grommunio).toBeUndefined();
    }
  });

  it("fills the grommunio section", () => {
    const config = resolveConfig({ backends: ["grommunio", "microsoft"], ...flat, grommunio: { ...grommunio, graphBaseUrl: "https://mail.example.com" } });
    expect(config.backends).toEqual(["grommunio", "microsoft"]);
    expect(config.grommunio).toEqual({ ...grommunio, scopes: DEFAULT_GROMMUNIO_SCOPES, graphBaseUrl: "https://mail.example.com/" });
    expect(config.graphBaseUrl).toBe("https://graph.microsoft.com/");
    expect(config.scopes).toEqual(DEFAULT_SCOPES);
  });

  it("writes the Graph server the way the browser does", () => {
    const config = resolveConfig({ ...flat, graphBaseUrl: "https://GRAPH.example.com", grommunio: { ...grommunio, graphBaseUrl: "https://m\u00e4il.example/graph" } });
    expect(config.grommunio?.graphBaseUrl).toBe("https://xn--mil-qla.example/graph/");
    expect(config.graphBaseUrl).toBe("https://graph.example.com/");
  });

  it("serves Graph from its own origin unless told otherwise", () => {
    expect(resolveConfig({ grommunio }).grommunio?.graphBaseUrl).toBe(`${window.location.origin}/`);
  });

  it("derives the backends from the sections", () => {
    expect(resolveConfig({ grommunio }).backends).toEqual(["grommunio"]);
    expect(resolveConfig({ ...flat, grommunio }).backends).toEqual(["grommunio", "microsoft"]);
    expect(resolveConfig({ ...flat, grommunio, backends: ["microsoft"] }).backends).toEqual(["microsoft"]);
  });

  it("rejects a bad list of backends", () => {
    for (const backends of [[], "grommunio", ["google"], ["microsoft", "microsoft"]]) {
      expect(() => resolveConfig({ ...flat, grommunio, backends })).toThrow(/backends must be/);
    }
  });

  it("requires the section of an enabled grommunio backend", () => {
    expect(() => resolveConfig({ ...flat, backends: ["grommunio"] })).toThrow(/needs a grommunio section/);
    expect(() => resolveConfig({ ...flat, backends: ["grommunio"], grommunio: "mail.example.com" })).toThrow(/grommunio must be an object/);
  });

  it("checks the grommunio section", () => {
    expect(() => resolveConfig({ grommunio: { clientId: "x" } })).toThrow(/grommunio\.authority must be an absolute URL/);
    expect(() => resolveConfig({ grommunio: { ...grommunio, clientId: "" } })).toThrow(/grommunio\.clientId/);
    expect(() => resolveConfig({ grommunio: { authority: grommunio.authority } })).toThrow(/grommunio\.clientId/);
    expect(() => resolveConfig({ grommunio: { ...grommunio, scopes: "openid" } })).toThrow(/grommunio\.scopes/);
    expect(() => resolveConfig({ grommunio: { ...grommunio, graphBaseUrl: 5 } })).toThrow(/grommunio\.graphBaseUrl/);
  });

  it("requires https outside the own machine", () => {
    expect(() => resolveConfig({ ...flat, authority: "http://login.example.com/common" })).toThrow(/authority must use https/);
    expect(() => resolveConfig({ ...flat, graphBaseUrl: "http://graph.example.com/" })).toThrow(/graphBaseUrl must use https/);
    expect(() => resolveConfig({ ...flat, redirectUri: "http://next.example.com" })).toThrow(/redirectUri must use https/);
    expect(() => resolveConfig({ ...flat, silentRedirectUri: "http://next.example.com/blank.html" })).toThrow(/silentRedirectUri must use https/);
    expect(() => resolveConfig({ grommunio: { ...grommunio, authority: "http://mail.example.com/auth" } })).toThrow(/grommunio\.authority must use https/);
    expect(() => resolveConfig({ grommunio: { ...grommunio, graphBaseUrl: "http://mail.example.com/" } })).toThrow(/grommunio\.graphBaseUrl must use https/);
    expect(() => resolveConfig({ ...flat, graphBaseUrl: "http://localhost.example.com/" })).toThrow(/must use https/);
    expect(() => resolveConfig({ ...flat, graphBaseUrl: "javascript:alert(1)" })).toThrow(/must use https/);
    expect(() => resolveConfig({ ...flat, graphBaseUrl: "ftp://localhost/" })).toThrow(/must use https/);
  });

  it("accepts http on the own machine", () => {
    for (const host of ["localhost:8080", "127.0.0.1:8080", "[::1]:8080", "app.localhost"]) {
      const config = resolveConfig({ ...flat, redirectUri: `http://${host}`, grommunio: { ...grommunio, authority: `http://${host}/auth`, graphBaseUrl: `http://${host}/` } });
      expect(config.grommunio?.graphBaseUrl).toBe(`http://${host}/`);
    }
  });

  it("rejects credentials in a URL", () => {
    expect(() => resolveConfig({ grommunio: { ...grommunio, graphBaseUrl: "https://user:secret@mail.example.com/" } })).toThrow(/must not contain credentials/);
  });

  it("reports every problem at once", () => {
    expect(() => resolveConfig({ authority: "x", interactionType: "frame", scopes: [1] }))
      .toThrow("Invalid config.json: authority must be an absolute URL; scopes must be an array of strings; interactionType must be \"redirect\" or \"popup\"");
  });

  it("accepts the example config", () => {
    const example = JSON.parse(readFileSync("public/config.example.json", "utf8"));
    const config = resolveConfig(example);
    expect(config.backends).toEqual(["grommunio", "microsoft"]);
    expect(config.grommunio?.scopes).toEqual(DEFAULT_GROMMUNIO_SCOPES);
  });
});

describe("validateConfig", () => {
  it("returns a valid config unchanged", () => {
    const config = resolveConfig(flat);
    expect(validateConfig(config)).toBe(config);
  });
});

describe("loadConfig", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  const load = async (response: unknown) => {
    vi.resetModules();
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetchMock);
    const mod = await import("../config");
    return { mod, fetchMock };
  };

  it("keeps an old flat config working", async () => {
    const { mod, fetchMock } = await load({ ok: true, json: async () => flat });
    const config = await mod.loadConfig();
    expect(config.backends).toEqual(["microsoft"]);
    expect(config.appId).toBe(flat.appId);
    expect(config.grommunio).toBeUndefined();
    expect(mod.default()).toBe(config);
    await mod.loadConfig();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the defaults when the file is missing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { mod } = await load({ ok: false, status: 404 });
    const config = await mod.loadConfig();
    expect(config.backends).toEqual(["microsoft"]);
    expect(config.appId).toBe("");
  });

  it("rejects an invalid file", async () => {
    const { mod } = await load({ ok: true, json: async () => ({ grommunio: { ...grommunio, authority: "http://mail.example.com/" } }) });
    await expect(mod.loadConfig()).rejects.toThrow(/grommunio\.authority must use https/);
  });
});
