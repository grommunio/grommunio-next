// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

// Read from config.json at startup so one static build fits every deployment
export type InteractionType = "redirect" | "popup";

export type BackendKind = "microsoft" | "grommunio";

export const BACKEND_KINDS: readonly BackendKind[] = ["microsoft", "grommunio"];

export type GrommunioConfig = {
  // OpenID Connect issuer, the discovery document is read below it
  authority: string;
  clientId: string;
  scopes: string[];
  // with trailing slash
  graphBaseUrl: string;
};

// appId, authority, scopes, graphBaseUrl and graphVersion describe the Microsoft backend
export type AppConfig = {
  // Order is the order of the choices at sign-in
  backends: BackendKind[];
  appId: string;
  authority: string;
  redirectUri: string;
  // Blank page for popups and hidden iframes, must be registered as well
  silentRedirectUri?: string;
  scopes: string[];
  // with trailing slash
  graphBaseUrl: string;
  graphVersion: string;
  interactionType: InteractionType;
  grommunio?: GrommunioConfig;
};

export const DEFAULT_SCOPES = [
  "openid",
  "profile",
  "offline_access",
  "User.Read",
  "MailboxSettings.ReadWrite",
  "Mail.ReadWrite",
  "Mail.Send",
  "Calendars.ReadWrite",
  "Calendars.Read.Shared",
  "Contacts.ReadWrite",
  "Tasks.ReadWrite",
  "People.Read",
];

export const DEFAULT_GROMMUNIO_SCOPES = ["openid", "profile", "gromox_graph"];

// Base path so sub-path deployments get the auth response.
// Root deployments keep the bare origin existing registrations use.
const defaultRedirectUri = (): string =>
  import.meta.env.BASE_URL && import.meta.env.BASE_URL !== "/"
    ? new URL(import.meta.env.BASE_URL, window.location.origin).href
    : window.location.origin;

const defaults: AppConfig = {
  backends: ["microsoft"],
  appId: "",
  authority: "https://login.microsoftonline.com/common",
  redirectUri: defaultRedirectUri(),
  scopes: DEFAULT_SCOPES,
  graphBaseUrl: "https://graph.microsoft.com/",
  graphVersion: "v1.0",
  interactionType: "redirect",
};

let config: AppConfig = defaults;
let loaded = false;

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

// Tokens travel to these addresses, so plain http is accepted on the own machine only
function urlProblem(value: unknown): string | null {
  if (typeof value !== "string") return "must be an absolute URL";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "must be an absolute URL";
  }
  const loopback = LOOPBACK_HOSTS.includes(url.hostname) || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return "must use https";
  if (url.username || url.password) return "must not contain credentials";
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(s => typeof s === "string");

export function validateConfig(value: AppConfig): AppConfig {
  const problems: string[] = [];
  const checkUrl = (name: string, url: unknown) => {
    const problem = urlProblem(url);
    if (problem) problems.push(`${name} ${problem}`);
  };
  const backends: unknown = value.backends;
  if (!Array.isArray(backends) || !backends.length || backends.some(b => !BACKEND_KINDS.includes(b))
    || new Set(backends).size !== backends.length) {
    problems.push('backends must be a list of "microsoft" and "grommunio" without repetition');
  }
  if (typeof value.appId !== "string") problems.push("appId must be a string");
  for (const key of ["authority", "redirectUri", "graphBaseUrl"] as const) checkUrl(key, value[key]);
  if (value.silentRedirectUri !== undefined) checkUrl("silentRedirectUri", value.silentRedirectUri);
  if (!isStringArray(value.scopes)) problems.push("scopes must be an array of strings");
  if (typeof value.graphVersion !== "string") problems.push("graphVersion must be a string");
  if (value.interactionType !== "redirect" && value.interactionType !== "popup") problems.push('interactionType must be "redirect" or "popup"');
  const grommunio: unknown = value.grommunio;
  if (grommunio !== undefined) {
    if (!isRecord(grommunio)) {
      problems.push("grommunio must be an object");
    } else {
      checkUrl("grommunio.authority", grommunio.authority);
      checkUrl("grommunio.graphBaseUrl", grommunio.graphBaseUrl);
      if (typeof grommunio.clientId !== "string" || !grommunio.clientId) problems.push("grommunio.clientId must be a non-empty string");
      if (!isStringArray(grommunio.scopes)) problems.push("grommunio.scopes must be an array of strings");
    }
  } else if (Array.isArray(backends) && backends.includes("grommunio")) {
    problems.push('the "grommunio" backend needs a grommunio section');
  }
  if (problems.length) throw new Error(`Invalid config.json: ${problems.join("; ")}`);
  return value;
}

const withTrailingSlash = (url: unknown) => typeof url === "string" && url && !url.endsWith("/") ? `${url}/` : url;

// The Graph client compares host names as text, so the address is kept the way
// the browser writes it: lower case, a non-ASCII name in its punycode form
function canonicalUrl(url: unknown): unknown {
  try {
    return typeof url === "string" && url ? new URL(url).href : url;
  } catch {
    // Reported by validateConfig
    return url;
  }
}

// A config without "backends" is one written for Microsoft only, unless it names a grommunio server
export function resolveConfig(json: unknown): AppConfig {
  const input = isRecord(json) ? json : {};
  const merged = { ...defaults, ...input } as AppConfig;
  merged.graphBaseUrl = canonicalUrl(merged.graphBaseUrl) as string;
  if (isRecord(input.grommunio)) {
    const section = {
      scopes: DEFAULT_GROMMUNIO_SCOPES,
      // The server usually delivers this app as well
      graphBaseUrl: `${window.location.origin}/`,
      ...input.grommunio,
    };
    merged.grommunio = { ...section, graphBaseUrl: canonicalUrl(withTrailingSlash(section.graphBaseUrl)) } as GrommunioConfig;
    if (input.backends === undefined) {
      merged.backends = typeof input.appId === "string" && input.appId ? ["grommunio", "microsoft"] : ["grommunio"];
    }
  }
  return validateConfig(merged);
}

// Fall back to defaults so a broken deployment shows an error, not a blank page
export async function loadConfig(): Promise<AppConfig> {
  if (loaded) return config;
  let json: unknown;
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: "no-store" });
    if (response.ok) {
      json = await response.json();
    } else {
      console.warn(`config.json could not be loaded (${response.status}), using defaults`);
    }
  } catch (err) {
    console.warn("config.json could not be loaded, using defaults", err);
  }
  // Invalid values are reported by the bootstrap error page
  config = resolveConfig(json);
  loaded = true;
  return config;
}

export default function getConfig(): AppConfig {
  return config;
}
