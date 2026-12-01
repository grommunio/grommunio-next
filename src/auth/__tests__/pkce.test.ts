import { describe, expect, it } from "vitest";
import { base64UrlDecode, base64UrlEncode, challengeFor, createVerifier, randomToken } from "../pkce";

describe("base64url", () => {
  it("uses the URL alphabet without padding", () => {
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe("-__-");
    expect(base64UrlEncode(new Uint8Array([1]))).toBe("AQ");
    expect(base64UrlEncode(new Uint8Array([]))).toBe("");
  });

  it("reads back what it wrote, with or without padding", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(Array.from(base64UrlDecode(base64UrlEncode(bytes)))).toEqual(Array.from(bytes));
    expect(Array.from(base64UrlDecode("AQ=="))).toEqual([1]);
    expect(Array.from(base64UrlDecode("-__-"))).toEqual([0xfb, 0xff, 0xfe]);
  });
});

describe("randomToken", () => {
  it("is URL safe and different every time", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => randomToken()));
    expect(tokens.size).toBe(50);
    tokens.forEach(token => expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/));
    expect(randomToken(8)).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });
});

describe("PKCE", () => {
  it("creates a verifier of the length and alphabet RFC 7636 asks for", () => {
    expect(createVerifier()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createVerifier()).not.toBe(createVerifier());
  });

  it("derives the S256 challenge of the RFC 7636 example", async () => {
    expect(await challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});
