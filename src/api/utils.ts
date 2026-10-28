// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { AuthenticationHandler, Client, HTTPMessageHandler, TelemetryHandler } from "@microsoft/microsoft-graph-client";
import type { AuthenticationProvider } from "@microsoft/microsoft-graph-client";
import getConfig from "../config";

export let graphClient: Client | undefined = undefined;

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

export function initGraphClient(authProvider: AuthenticationProvider): Client {
  const config = getConfig();
  graphClient = Client.initWithMiddleware({
    middleware: middlewareChain(authProvider),
    baseUrl: config.graphBaseUrl,
    defaultVersion: config.graphVersion,
    customHosts: customHostsFor(config.graphBaseUrl),
  });
  return graphClient;
}

export function ensureClient(authProvider: AuthenticationProvider): Client {
  return graphClient || initGraphClient(authProvider);
}

export function resetGraphClient() {
  graphClient = undefined;
}
