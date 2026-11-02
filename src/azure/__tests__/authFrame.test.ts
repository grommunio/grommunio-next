import { describe, expect, it } from "vitest";
import { isAuthResponseFrame } from "../authFrame";

const frame = (url: string, kind: "top" | "iframe" | "popup") => {
  const { hash, search } = new URL(url);
  const win: any = { location: { hash, search }, opener: kind === "popup" ? {} : null };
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
});
