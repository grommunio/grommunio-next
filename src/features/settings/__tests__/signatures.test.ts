import { beforeEach, describe, expect, it } from "vitest";
import { loadSignatures, normalizeSignatures, putSignature, removeSignature, saveSignatures, signatureFor, toMailPrefs } from "../signatures";

const none = { signature: "", signatureOnNew: true, signatureOnReply: false };
const work = { id: "w", name: "Work", html: "<p>Work</p>" };
const home = { id: "h", name: "Home", html: "<p>Home</p>" };

describe("signatures", () => {
  beforeEach(() => window.localStorage.clear());

  it("starts empty without an old signature", () => {
    expect(loadSignatures(none, "Signature")).toEqual({ signatures: [], defaultNew: null, defaultReply: null });
  });

  it("takes over the single signature of older versions", () => {
    const loaded = loadSignatures({ signature: "<p>Bye</p>", signatureOnNew: true, signatureOnReply: false }, "Signature");
    expect(loaded.signatures).toEqual([{ id: loaded.defaultNew, name: "Signature", html: "<p>Bye</p>" }]);
    expect(loaded.defaultReply).toBeNull();
  });

  it("prefers what was saved and survives damaged data", () => {
    saveSignatures({ signatures: [work, home], defaultNew: "w", defaultReply: "h" });
    expect(loadSignatures({ ...none, signature: "<p>Old</p>" }, "Signature")).toEqual({ signatures: [work, home], defaultNew: "w", defaultReply: "h" });
    window.localStorage.setItem("mail.signatures", "{nope");
    expect(loadSignatures(none, "Signature").signatures).toEqual([]);
  });

  it("drops invalid entries and defaults that point nowhere", () => {
    expect(normalizeSignatures({ signatures: [work, { id: 1 }, null], defaultNew: "gone", defaultReply: "w" }))
      .toEqual({ signatures: [work], defaultNew: null, defaultReply: "w" });
    expect(normalizeSignatures(null)).toEqual({ signatures: [], defaultNew: null, defaultReply: null });
  });

  it("uses the first signature for new messages and replaces by id", () => {
    let settings = putSignature({ signatures: [], defaultNew: null, defaultReply: null }, work);
    expect(settings.defaultNew).toBe("w");
    settings = putSignature(settings, home);
    expect(settings.defaultNew).toBe("w");
    settings = putSignature(settings, { ...work, name: "Office" });
    expect(settings.signatures.map(s => s.name)).toEqual(["Office", "Home"]);
  });

  it("clears the defaults of a removed signature", () => {
    const settings = removeSignature({ signatures: [work, home], defaultNew: "w", defaultReply: "h" }, "w");
    expect(settings).toEqual({ signatures: [home], defaultNew: null, defaultReply: "h" });
    expect(signatureFor(settings, "new")).toBeUndefined();
    expect(signatureFor(settings, "reply")).toEqual(home);
  });

  it("maps the defaults to the single-signature preferences", () => {
    expect(toMailPrefs({ signatures: [work, home], defaultNew: "w", defaultReply: "w" })).toEqual({ signature: "<p>Work</p>", signatureOnNew: true, signatureOnReply: true });
    expect(toMailPrefs({ signatures: [work, home], defaultNew: null, defaultReply: "h" })).toEqual({ signature: "<p>Home</p>", signatureOnNew: false, signatureOnReply: true });
    expect(toMailPrefs({ signatures: [work, home], defaultNew: "w", defaultReply: "h" })).toEqual({ signature: "<p>Work</p>", signatureOnNew: true, signatureOnReply: false });
    expect(toMailPrefs({ signatures: [work], defaultNew: null, defaultReply: null })).toEqual({ signature: "", signatureOnNew: false, signatureOnReply: false });
  });
});
