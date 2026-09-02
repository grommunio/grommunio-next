import { describe, expect, it } from "vitest";
import reducer, { roamingApplied, toggleFavoriteCategory, toggleFavoritePerson } from "../mailSlice";
import { DEFAULT_MAIL_PREFS, loadFavoritePeople, loadPinned, loadPrefs, loadRoamingStamp } from "../prefs";
import { parseRoaming, ROAMING_MAX_BYTES, roamingDocument, roamingPrefs, roamingSnapshot } from "../roaming";
import { selectRoamingJson } from "../selectors";
import { rememberBackend } from "../../../auth/session";
import type { RootState } from "../../../store";

const initial = () => reducer(undefined, { type: "init" });

describe("roaming settings", () => {
  it("keeps pane sizes and notifications with the browser", () => {
    const prefs = roamingPrefs({ ...DEFAULT_MAIL_PREFS, signature: "<b>Me</b>", listWidth: 500 });
    expect(prefs.signature).toBe("<b>Me</b>");
    expect(prefs.density).toBe("comfortable");
    expect(prefs).not.toHaveProperty("listWidth");
    expect(prefs).not.toHaveProperty("folderPaneVisible");
    expect(prefs).not.toHaveProperty("desktopNotifications");
    expect(prefs).not.toHaveProperty("reminderNotifications");
  });

  it("snapshots what roams", () => {
    const state = { ...initial(), favoriteFolders: ["f1"], favoriteCategories: ["Work"], pinned: ["a", "b"], pinFolders: { a: "inbox" } };
    const snapshot = roamingSnapshot(state);
    expect(snapshot.favoriteFolders).toEqual(["f1"]);
    expect(snapshot.favoriteCategories).toEqual(["Work"]);
    expect(snapshot.pinned).toEqual([{ id: "a", folderId: "inbox" }, { id: "b" }]);
  });

  it("leaves out large settings until the document fits the mailbox", () => {
    const size = (json: string) => new TextEncoder().encode(json).length;
    const small = roamingSnapshot({ ...initial(), favoriteFolders: ["f1"] });
    const whole = roamingDocument(small, 5);
    expect(whole.trimmed).toBe(false);
    expect(JSON.parse(whole.json)).toEqual({ ...small, updated: 5 });

    const templates = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, html: "x".repeat(20000) }));
    const state = initial();
    const big = roamingSnapshot({ ...state, favoriteFolders: ["f1"], prefs: { ...state.prefs, signature: "s".repeat(200000), templates } });
    const noSignature = roamingDocument(big, 5);
    expect(noSignature.trimmed).toBe(true);
    expect(size(noSignature.json)).toBeLessThanOrEqual(ROAMING_MAX_BYTES);
    expect(JSON.parse(noSignature.json).prefs).not.toHaveProperty("signature");
    expect(JSON.parse(noSignature.json).prefs.templates).toHaveLength(10);
    expect(JSON.parse(noSignature.json).favoriteFolders).toEqual(["f1"]);
    // The snapshot itself is left alone
    expect(big.prefs.signature).toHaveLength(200000);

    // Bytes count, not characters
    const wide = roamingSnapshot({ ...state, prefs: { ...state.prefs, signature: "\u00e4".repeat(140000) } });
    expect(roamingDocument(wide, 5).trimmed).toBe(true);

    const both = roamingSnapshot({ ...state, prefs: { ...state.prefs, signature: "s", templates: [...templates, ...templates] } });
    const bare = JSON.parse(roamingDocument(both, 5).json);
    expect(bare.prefs).not.toHaveProperty("signature");
    expect(bare.prefs).not.toHaveProperty("templates");
    // The other side keeps its own signature and templates then
    const parsed = parseRoaming(roamingDocument(both, 5).json, DEFAULT_MAIL_PREFS)!;
    expect(parsed.prefs).not.toHaveProperty("signature");
    expect(parsed.prefs).not.toHaveProperty("templates");
  });

  it("only changes the selector result when roamed state does", () => {
    const state = initial();
    const before = selectRoamingJson({ mail: state } as RootState);
    expect(selectRoamingJson({ mail: { ...state, prefs: { ...state.prefs, listWidth: 777 } } } as RootState)).toBe(before);
    expect(selectRoamingJson({ mail: { ...state, prefs: { ...state.prefs, density: "compact" } } } as RootState)).not.toBe(before);
  });

  it("takes only what it understands from the stored value", () => {
    const parsed = parseRoaming(JSON.stringify({
      updated: 42,
      prefs: { density: "compact", signature: 5, listWidth: 900, unknown: true },
      favoriteFolders: ["f1", 7],
      favoritePeople: [{ name: "Anna", address: "anna@example.com" }, { address: "bob@example.com" }, { name: "Nobody" }],
      favoriteCategories: "Work",
      pinned: [{ id: "a", folderId: "inbox" }, { id: "b", folderId: 3 }, "c"],
    }), DEFAULT_MAIL_PREFS);
    expect(parsed).toEqual({
      updated: 42,
      prefs: { density: "compact" },
      favoriteFolders: ["f1"],
      favoritePeople: [{ name: "Anna", address: "anna@example.com" }, { name: "bob@example.com", address: "bob@example.com" }],
      favoriteCategories: [],
      pinned: [{ id: "a", folderId: "inbox" }, { id: "b" }],
    });
  });

  it("rejects values that are no settings", () => {
    expect(parseRoaming(null, DEFAULT_MAIL_PREFS)).toBeNull();
    expect(parseRoaming("not json", DEFAULT_MAIL_PREFS)).toBeNull();
    expect(parseRoaming(JSON.stringify({ prefs: {} }), DEFAULT_MAIL_PREFS)).toBeNull();
  });

  it("applies newer settings and stores them locally", () => {
    const before = initial();
    const state = reducer({ ...before, prefs: { ...before.prefs, listWidth: 555 } }, roamingApplied({
      updated: 1234,
      prefs: { density: "compact", signature: "Regards" },
      favoriteFolders: ["f1"],
      favoritePeople: [{ name: "Anna", address: "anna@example.com" }],
      favoriteCategories: ["Work"],
      pinned: [{ id: "a", folderId: "inbox" }, { id: "b" }],
    }));
    expect(state.prefs.density).toBe("compact");
    expect(state.prefs.signature).toBe("Regards");
    expect(state.prefs.listWidth).toBe(555);
    expect(state.favoriteFolders).toEqual(["f1"]);
    expect(state.pinned).toEqual(["a", "b"]);
    expect(state.pinFolders).toEqual({ a: "inbox" });
    expect(loadPrefs().signature).toBe("Regards");
    expect(loadFavoritePeople()).toEqual([{ name: "Anna", address: "anna@example.com" }]);
    expect(loadPinned()).toEqual([{ id: "a", folderId: "inbox" }, { id: "b" }]);
    expect(loadRoamingStamp()).toBe(1234);
  });
});

describe("focused inbox default", () => {
  it("is on where the server sorts incoming mail and off on a grommunio server", () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    expect(loadPrefs().focusedInbox).toBe(true);
    rememberBackend("microsoft");
    expect(loadPrefs().focusedInbox).toBe(true);
    rememberBackend("grommunio");
    expect(loadPrefs().focusedInbox).toBe(false);
  });

  it("follows what the user chose on either", () => {
    rememberBackend("grommunio");
    window.localStorage.setItem("mail.prefs", JSON.stringify({ focusedInbox: true }));
    expect(loadPrefs().focusedInbox).toBe(true);
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
});

describe("favorite people and categories", () => {
  it("toggles a person by address", () => {
    let state = reducer(initial(), toggleFavoritePerson({ name: "Anna", address: "Anna@Example.com" }));
    expect(state.favoritePeople).toEqual([{ name: "Anna", address: "Anna@Example.com" }]);
    state = reducer(state, toggleFavoritePerson({ name: "A.", address: "anna@example.com" }));
    expect(state.favoritePeople).toEqual([]);
  });

  it("toggles a category", () => {
    let state = reducer(initial(), toggleFavoriteCategory("Work"));
    expect(state.favoriteCategories).toEqual(["Work"]);
    state = reducer(state, toggleFavoriteCategory("Work"));
    expect(state.favoriteCategories).toEqual([]);
  });
});
