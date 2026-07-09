// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { AuthenticationHandler, Client, HTTPMessageHandler, TelemetryHandler } from "@microsoft/microsoft-graph-client";
import type { AuthenticationProvider } from "@microsoft/microsoft-graph-client";
import { currentSession } from "../auth/session";
import type { SessionProvider } from "../auth/types";

export let graphClient: Client | undefined = undefined;
let baseUrl: string | undefined = undefined;

// SDK only sends the token to Graph hosts and customHosts, by bare hostname, https only
export function customHostsFor(baseUrl: string): Set<string> | undefined {
  try {
    return new Set([new URL(baseUrl).hostname.toLowerCase()]);
  } catch {
    return undefined;
  }
}

// The SDK's browser chain without its RetryHandler: api/graph.ts retries itself,
// two layers would multiply the attempts while holding a connection.
function middlewareChain(authProvider: AuthenticationProvider) {
  const authentication = new AuthenticationHandler(authProvider);
  const telemetry = new TelemetryHandler();
  authentication.setNext(telemetry);
  telemetry.setNext(new HTTPMessageHandler());
  return authentication;
}

const isSession = (provider?: AuthenticationProvider): provider is SessionProvider =>
  typeof (provider as SessionProvider | undefined)?.graphBaseUrl === "string";

// The SDK looks the host up in customHosts as it is written in the request,
// so both get the spelling of the URL parser (punycode for a non-ASCII name)
function parsedUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

// Server and version are those of the session, its token goes to that host only
export function initGraphClient(provider: SessionProvider): Client {
  graphClient = Client.initWithMiddleware({
    middleware: middlewareChain(provider),
    baseUrl: parsedUrl(provider.graphBaseUrl),
    defaultVersion: provider.graphVersion,
    customHosts: customHostsFor(provider.graphBaseUrl),
  });
  baseUrl = provider.graphBaseUrl;
  return graphClient;
}

export function ensureClient(authProvider?: AuthenticationProvider): Client {
  if (graphClient) return graphClient;
  const session = isSession(authProvider) ? authProvider : currentSession();
  if (!session) throw new Error("No session to take the Graph server from");
  return initGraphClient(session);
}

export function resetGraphClient() {
  graphClient = undefined;
  baseUrl = undefined;
}

// Origin of the server the client talks to. Links from a response (next page,
// upload) are only followed there. Undefined while there is no client.
export function graphBaseOrigin(): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl).origin;
  } catch {
    return undefined;
  }
}

// False for a relative link too: the server only hands out absolute ones
export function isGraphLink(link: string): boolean {
  const origin = graphBaseOrigin();
  try {
    return origin !== undefined && new URL(link).origin === origin;
  } catch {
    return false;
  }
}
