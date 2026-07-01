import { describe, expect, it } from "vitest";
import { GROMMUNIO_AUTH_WINDOW_PREFIX, GROMMUNIO_PENDING_PREFIX, isAuthResponseFrame } from "../authFrame";

const MSAL_POPUP = "msal.client-id.User.Read.https://login.example.com.1234";

const frame = (url: string, kind: "top" | "iframe" | "popup" | "opened", name = MSAL_POPUP) => {
  const { hash, search } = new URL(url);
  const win: any = {
    location: { hash, search },
    opener: kind === "popup" || kind === "opened" ? {} : null,
    name: kind === "popup" ? name : "",
  };
  win.parent = kind === "iframe" ? {} : win;
  return win;
};

describe("isAuthResponseFrame", () => {
  it("detects the response in a hidden iframe or popup", () => {
    expect(isAuthResponseFrame(frame("https://next.example.com/#code=abc&state=xyz", "iframe"))).toBe(true);
    expect(isAuthResponseFrame(frame("https://next.example.com/#error=login_required&state=xyz", "iframe"))).toBe(true);
    expect(isAuthResponseFrame(frame("https://next.example.com/?code=abc&state=xyz", "popup"))).toBe(true);
  });

  it("detects the response in a popup of the grommunio sign-in", () => {
    const name = `${GROMMUNIO_AUTH_WINDOW_PREFIX}1234`;
    expect(isAuthResponseFrame(frame("https://next.example.com/?code=abc&state=xyz", "popup", name))).toBe(true);
    expect(isAuthResponseFrame(frame("https://next.example.com/?error=access_denied&state=xyz", "popup", name))).toBe(true);
    expect(isAuthResponseFrame(frame("https://next.example.com/mail/inbox", "popup", name))).toBe(false);
    expect(isAuthResponseFrame(frame("https://next.example.com/?code=abc&state=xyz", "popup", "grommunio"))).toBe(false);
  });

  it("starts the app after a redirect sign-in", () => {
    expect(isAuthResponseFrame(frame("https://next.example.com/#code=abc&state=xyz", "top"))).toBe(false);
  });

  it("starts the app in a tab opened from another page", () => {
    expect(isAuthResponseFrame(frame("https://next.example.com/mail/inbox", "popup"))).toBe(false);
    expect(isAuthResponseFrame(frame("https://next.example.com/mail?q=state", "popup"))).toBe(false);
  });

  it("starts the app after a redirect sign-in in a popout or a tab with an opener", () => {
    expect(isAuthResponseFrame(frame("https://next.example.com/#code=abc&state=xyz", "opened"))).toBe(false);
    expect(isAuthResponseFrame(frame("https://next.example.com/?error=access_denied&state=xyz", "opened"))).toBe(false);
  });

  // window.open(url, name) of a foreign page chose the name, the sign-in left by redirect
  it("starts the app after a redirect sign-in in a window named like a popup", () => {
    const name = `${GROMMUNIO_AUTH_WINDOW_PREFIX}x`;
    const stored = (records: Record<string, string>) => ({ getItem: (key: string) => records[key] ?? null });
    const win = frame("https://next.example.com/?code=abc&state=xyz", "popup", name);
    win.sessionStorage = stored({ [`${GROMMUNIO_PENDING_PREFIX}xyz`]: JSON.stringify({ verifier: "v", nonce: "n", mode: "redirect", created: 1 }) });
    expect(isAuthResponseFrame(win)).toBe(false);
    // A real popup holds no record, or that of another sign-in copied from its opener
    win.sessionStorage = stored({ [`${GROMMUNIO_PENDING_PREFIX}other`]: JSON.stringify({ mode: "redirect" }) });
    expect(isAuthResponseFrame(win)).toBe(true);
    win.sessionStorage = stored({ [`${GROMMUNIO_PENDING_PREFIX}xyz`]: JSON.stringify({ mode: "popup" }) });
    expect(isAuthResponseFrame(win)).toBe(true);
    win.sessionStorage = { getItem: () => { throw new Error("blocked"); } };
    expect(isAuthResponseFrame(win)).toBe(true);
  });

  it("reads the kind of sign-in from the state of MSAL", () => {
    const state = (interactionType: string) => encodeURIComponent(`${btoa(JSON.stringify({ id: "1", meta: { interactionType } }))}|user`);
    expect(isAuthResponseFrame(frame(`https://next.example.com/#code=abc&state=${state("redirect")}`, "popup"))).toBe(false);
    expect(isAuthResponseFrame(frame(`https://next.example.com/#code=abc&state=${state("popup")}`, "popup"))).toBe(true);
    // Hidden iframes never start the app
    expect(isAuthResponseFrame(frame(`https://next.example.com/#code=abc&state=${state("redirect")}`, "iframe"))).toBe(true);
  });
});
