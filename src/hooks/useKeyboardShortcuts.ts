// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useEffect, useRef } from "react";

export type Shortcut = {
  // KeyboardEvent.key, case insensitive
  key: string;
  // KeyboardEvent.code, for keys whose character changes with Shift or Alt (Ctrl+Shift+1 is "!")
  code?: string;
  ctrl?: boolean;
  shift?: boolean;
  // For symbols like "?" that need Shift on some keyboard layouts only
  anyShift?: boolean;
  alt?: boolean;
  allowInInput?: boolean;
  handler: (e: KeyboardEvent) => void;
};

// Inputs that take no text, their focus must not swallow the shortcuts
const NON_TEXT_INPUTS = ["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"];

const isToggle = (target: EventTarget | null): boolean => {
  const el = target as HTMLInputElement | null;
  return el?.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio");
};

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.includes((el as HTMLInputElement).type);
  return tag === "TEXTAREA" || tag === "SELECT";
}

type KeyState = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

export function matchesShortcut(e: KeyState, shortcut: Shortcut): boolean {
  if (shortcut.code ? e.code !== shortcut.code : e.key.toLowerCase() !== shortcut.key.toLowerCase()) return false;
  if (Boolean(shortcut.ctrl) !== (e.ctrlKey || e.metaKey)) return false;
  if (!shortcut.anyShift && Boolean(shortcut.shift) !== e.shiftKey) return false;
  return Boolean(shortcut.alt) === e.altKey;
}

export default function useKeyboardShortcuts(shortcuts: Shortcut[], enabled = true) {
  const ref = useRef(shortcuts);
  ref.current = shortcuts;

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      // Menus, dialogs and pickers own the keyboard while they are open
      if (document.querySelector(".MuiModal-root:not([aria-hidden='true']), .MuiPopover-root, [role='menu'], [role='dialog']")) return;
      // Inline widgets such as the sidebar date calendar handle their own keys
      if (e.defaultPrevented || (e.target as HTMLElement | null)?.closest?.("[role='grid']")) return;
      // Space and Enter keep toggling a focused checkbox
      if (isToggle(e.target) && (e.key === " " || e.key === "Enter")) return;
      const typing = isTyping(e.target);
      for (const shortcut of ref.current) {
        if (typing && !shortcut.allowInInput) continue;
        if (!matchesShortcut(e, shortcut)) continue;
        e.preventDefault();
        shortcut.handler(e);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
