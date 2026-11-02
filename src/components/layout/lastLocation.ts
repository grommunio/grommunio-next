// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

// Where the user was in each module, so switching back returns there.
// Per tab, and gone when the tab is closed.
const KEY = "shell.lastLocations";

let locations: Record<string, string> | undefined;

function load(): Record<string, string> {
  if (locations) return locations;
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(KEY) || "{}");
    locations = stored && typeof stored === "object" && !Array.isArray(stored) ? stored as Record<string, string> : {};
  } catch {
    locations = {};
  }
  return locations;
}

export const moduleOf = (pathname: string): string => pathname.split("/")[1] || "";

// The search is left out on purpose: coming back to a module starts without one
export function rememberLocation(pathname: string) {
  const module = moduleOf(pathname);
  if (!module || module === "login" || load()[module] === pathname) return;
  load()[module] = pathname;
  try { window.sessionStorage.setItem(KEY, JSON.stringify(locations)); } catch { /* storage disabled */ }
}

export function lastLocation(route: string): string {
  const stored = load()[moduleOf(route)];
  return typeof stored === "string" && (stored === route || stored.startsWith(route + "/")) ? stored : route;
}

export function forgetLocations() {
  locations = {};
  try { window.sessionStorage.removeItem(KEY); } catch { /* storage disabled */ }
}
