import { describe, expect, it } from "vitest";
import { isAuthResponseFrame } from "../authFrame";

const frame = (url: string, kind: "top" | "iframe" | "popup" | "opened") => {
  const { hash, search } = new URL(url);
  const win: any = {
    location: { hash, search },
    opener: kind === "popup" || kind === "opened" ? {} : null,
    name: kind === "popup" ? "msal.client-id.User.Read.https://login.example.com.1234" : "",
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

  it("reads the kind of sign-in from the state of MSAL", () => {
    const state = (interactionType: string) => encodeURIComponent(`${btoa(JSON.stringify({ id: "1", meta: { interactionType } }))}|user`);
    expect(isAuthResponseFrame(frame(`https://next.example.com/#code=abc&state=${state("redirect")}`, "popup"))).toBe(false);
    expect(isAuthResponseFrame(frame(`https://next.example.com/#code=abc&state=${state("popup")}`, "popup"))).toBe(true);
    // Hidden iframes never start the app
    expect(isAuthResponseFrame(frame(`https://next.example.com/#code=abc&state=${state("redirect")}`, "iframe"))).toBe(true);
  });
});
