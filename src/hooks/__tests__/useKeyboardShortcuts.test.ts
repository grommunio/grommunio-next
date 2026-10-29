import { describe, expect, it } from "vitest";
import { isTyping, matchesShortcut } from "../useKeyboardShortcuts";

const input = (type: string) => Object.assign(document.createElement("input"), { type });
const keys = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init });
const handler = () => undefined;

describe("isTyping", () => {
  it("is true for text fields only", () => {
    expect(isTyping(input("text"))).toBe(true);
    expect(isTyping(input("search"))).toBe(true);
    expect(isTyping(document.createElement("textarea"))).toBe(true);
    expect(isTyping(document.createElement("select"))).toBe(true);
    expect(isTyping(input("checkbox"))).toBe(false);
    expect(isTyping(input("radio"))).toBe(false);
    expect(isTyping(document.createElement("button"))).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});

describe("matchesShortcut", () => {
  it("compares the key case insensitively with exact modifiers", () => {
    expect(matchesShortcut(keys({ key: "A", shiftKey: true }), { key: "a", shift: true, handler })).toBe(true);
    expect(matchesShortcut(keys({ key: "a" }), { key: "a", shift: true, handler })).toBe(false);
    expect(matchesShortcut(keys({ key: "a", ctrlKey: true }), { key: "a", handler })).toBe(false);
    expect(matchesShortcut(keys({ key: "a", metaKey: true }), { key: "a", ctrl: true, handler })).toBe(true);
  });

  it("matches the physical key when a code is given", () => {
    const shortcut = { key: "1", code: "Digit1", ctrl: true, shift: true, handler };
    expect(matchesShortcut(keys({ key: "!", code: "Digit1", ctrlKey: true, shiftKey: true }), shortcut)).toBe(true);
    expect(matchesShortcut(keys({ key: "1", code: "Numpad1", ctrlKey: true, shiftKey: true }), shortcut)).toBe(false);
  });

  it("ignores Shift for symbols", () => {
    const shortcut = { key: "?", anyShift: true, handler };
    expect(matchesShortcut(keys({ key: "?", shiftKey: true }), shortcut)).toBe(true);
    expect(matchesShortcut(keys({ key: "?" }), shortcut)).toBe(true);
    expect(matchesShortcut(keys({ key: "?", altKey: true }), shortcut)).toBe(false);
  });
});
