// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect } from "vitest";
import {
  addRowKeys,
  calendarNavKey,
  calendarUndoKey,
  createKeyHint,
  pageKeyHint,
  taskTip,
  todayKeyHint,
  type NavKeyEvent,
  type UndoKeyEvent,
} from "./calendarNavKey";

function key(k: string, over: Partial<NavKeyEvent> = {}): NavKeyEvent {
  return { key: k, metaKey: false, ctrlKey: false, altKey: false, target: null, ...over };
}

function el(tagName: string, isContentEditable = false): EventTarget {
  return { tagName, isContentEditable } as unknown as EventTarget;
}

describe("calendarNavKey", () => {
  it("steps and jumps on the bare keys", () => {
    expect(calendarNavKey(key("ArrowLeft"), false)).toBe("prev");
    expect(calendarNavKey(key("ArrowRight"), false)).toBe("next");
    expect(calendarNavKey(key("t"), false)).toBe("today");
    expect(calendarNavKey(key("T"), false)).toBe("today");
    expect(calendarNavKey(key("x"), false)).toBeNull();
  });

  // The bug: the listener is on `window`, so focus on a dialog's button paged the grid behind it.
  it("does nothing while a dialog is open, even with focus on a button", () => {
    for (const k of ["ArrowLeft", "ArrowRight", "t"]) {
      expect(calendarNavKey(key(k, { target: el("BUTTON") }), true)).toBeNull();
    }
    expect(calendarNavKey(key("ArrowLeft", { target: el("BUTTON") }), false)).toBe("prev");
  });

  it("leaves app shortcuts and typing alone", () => {
    expect(calendarNavKey(key("ArrowLeft", { metaKey: true }), false)).toBeNull();
    expect(calendarNavKey(key("ArrowRight", { ctrlKey: true }), false)).toBeNull();
    expect(calendarNavKey(key("t", { altKey: true }), false)).toBeNull();
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(calendarNavKey(key("ArrowLeft", { target: el(tag) }), false)).toBeNull();
    }
    expect(calendarNavKey(key("t", { target: el("DIV", true) }), false)).toBeNull();
  });

  it("leaves Ctrl+Z to the Undo decision", () => {
    expect(calendarNavKey(key("z", { ctrlKey: true }), false)).toBeNull();
  });

  // Google's keys (#884, C10): c is the full editor, Shift+C the quick one.
  it("c creates, Shift+C quick-creates; not with Ctrl, in a field, or behind a dialog", () => {
    expect(calendarNavKey(key("c"), false)).toBe("create");
    expect(calendarNavKey(key("C", { shiftKey: true }), false)).toBe("quick-create");
    // Ctrl+C stays copy, and Cmd/Alt+C are the app's.
    expect(calendarNavKey(key("c", { ctrlKey: true }), false)).toBeNull();
    expect(calendarNavKey(key("c", { metaKey: true }), false)).toBeNull();
    expect(calendarNavKey(key("c", { altKey: true }), false)).toBeNull();
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(calendarNavKey(key("c", { target: el(tag) }), false)).toBeNull();
    }
    expect(calendarNavKey(key("c", { target: el("DIV", true) }), false)).toBeNull();
    expect(calendarNavKey(key("c", { target: el("BUTTON") }), true)).toBeNull();
    expect(calendarNavKey(key("C", { shiftKey: true }), true)).toBeNull();
  });

  // Month and Year run their periods down the screen, so ↑ and ↓ page them as ← and → do; the day
  // grids and the agenda scroll with ↑ and ↓, so they get nothing.
  it("pages with ↑ and ↓ only where the view says its periods run vertically", () => {
    expect(calendarNavKey(key("ArrowUp"), false, true)).toBe("prev");
    expect(calendarNavKey(key("ArrowDown"), false, true)).toBe("next");
    expect(calendarNavKey(key("ArrowUp"), false)).toBeNull();
    expect(calendarNavKey(key("ArrowDown"), false)).toBeNull();
    expect(calendarNavKey(key("ArrowUp"), false, false)).toBeNull();
    // ← and → are the same either way.
    expect(calendarNavKey(key("ArrowLeft"), false, true)).toBe("prev");
    expect(calendarNavKey(key("ArrowRight"), false, true)).toBe("next");
  });

  it("gives ↑ and ↓ the same gates as ← and →", () => {
    for (const k of ["ArrowUp", "ArrowDown"]) {
      expect(calendarNavKey(key(k, { target: el("BUTTON") }), true, true)).toBeNull();
      expect(calendarNavKey(key(k, { metaKey: true }), false, true)).toBeNull();
      expect(calendarNavKey(key(k, { ctrlKey: true }), false, true)).toBeNull();
      expect(calendarNavKey(key(k, { altKey: true }), false, true)).toBeNull();
      for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
        expect(calendarNavKey(key(k, { target: el(tag) }), false, true)).toBeNull();
      }
      expect(calendarNavKey(key(k, { target: el("DIV", true) }), false, true)).toBeNull();
    }
  });

  // Google's keys: j or n for the next period, k or p for the previous, in every view ← and → page.
  it("pages with Google's j n k p in every view, ↑ and ↓ or not", () => {
    for (const vertical of [false, true]) {
      for (const k of ["j", "n"]) expect(calendarNavKey(key(k), false, vertical)).toBe("next");
      for (const k of ["k", "p"]) expect(calendarNavKey(key(k), false, vertical)).toBe("prev");
    }
    // Caps Lock types the capital, as it does for `t`.
    expect(calendarNavKey(key("J"), false)).toBe("next");
    expect(calendarNavKey(key("P"), false)).toBe("prev");
  });

  it("gives j n k p the same gates as the arrows", () => {
    for (const k of ["j", "n", "k", "p"]) {
      expect(calendarNavKey(key(k, { target: el("BUTTON") }), true)).toBeNull();
      // Ctrl+K is the command palette's, Ctrl+N and Ctrl+P the system's.
      expect(calendarNavKey(key(k, { ctrlKey: true }), false)).toBeNull();
      expect(calendarNavKey(key(k, { metaKey: true }), false)).toBeNull();
      expect(calendarNavKey(key(k, { altKey: true }), false)).toBeNull();
      for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
        expect(calendarNavKey(key(k, { target: el(tag) }), false)).toBeNull();
      }
      expect(calendarNavKey(key(k, { target: el("DIV", true) }), false)).toBeNull();
    }
  });

  it("leaves the other letters alone", () => {
    for (const k of ["a", "d", "m", "w", "y", "x", "Tab", "ArrowUpX"]) {
      expect(calendarNavKey(key(k), false, true)).toBeNull();
    }
  });

  it("reads Shift, not the letter's case, so Caps Lock doesn't change the surface", () => {
    // Caps Lock on: the key reads "C" with no Shift held.
    expect(calendarNavKey(key("C"), false)).toBe("create");
    // Caps Lock on and Shift held: the key reads "c".
    expect(calendarNavKey(key("c", { shiftKey: true }), false)).toBe("quick-create");
  });
});

// What the ‹ and › buttons say of their keys is built from the same table the decision reads, so a
// key they name always pages.
describe("pageKeyHint", () => {
  it("names the keys for a tooltip and for aria-keyshortcuts", () => {
    expect(pageKeyHint("prev", false)).toEqual({
      glyphs: "←, k or p",
      shortcuts: "ArrowLeft k p",
    });
    expect(pageKeyHint("next", false)).toEqual({
      glyphs: "→, j or n",
      shortcuts: "ArrowRight j n",
    });
  });

  it("adds ↑ and ↓ where the periods run down the screen", () => {
    expect(pageKeyHint("prev", true)).toEqual({
      glyphs: "←, ↑, k or p",
      shortcuts: "ArrowLeft ArrowUp k p",
    });
    expect(pageKeyHint("next", true)).toEqual({
      glyphs: "→, ↓, j or n",
      shortcuts: "ArrowRight ArrowDown j n",
    });
  });

  it("only names keys that page, in the direction named", () => {
    for (const vertical of [false, true]) {
      for (const nav of ["prev", "next"] as const) {
        const { shortcuts } = pageKeyHint(nav, vertical);
        for (const k of shortcuts.split(" ")) {
          expect(calendarNavKey(key(k), false, vertical)).toBe(nav);
        }
      }
    }
  });
});

// WCAG 2.2 SC 2.1.4: with single-key shortcuts turned off (Settings → Accessibility → Keyboard) every
// character-key shortcut does nothing, and the arrows, which are named keys, still page.
describe("calendarNavKey with single-key shortcuts off", () => {
  it("ignores t, c, Shift+C, j, k, n and p, in either case", () => {
    for (const vertical of [false, true]) {
      for (const k of ["t", "T", "c", "C", "j", "J", "k", "K", "n", "N", "p", "P"]) {
        expect(calendarNavKey(key(k), false, vertical, false), k).toBeNull();
        expect(calendarNavKey(key(k, { shiftKey: true }), false, vertical, false), k).toBeNull();
      }
    }
  });

  it("still pages with the arrows, and with ↑ and ↓ where the periods run down the screen", () => {
    expect(calendarNavKey(key("ArrowLeft"), false, false, false)).toBe("prev");
    expect(calendarNavKey(key("ArrowRight"), false, false, false)).toBe("next");
    expect(calendarNavKey(key("ArrowUp"), false, true, false)).toBe("prev");
    expect(calendarNavKey(key("ArrowDown"), false, true, false)).toBe("next");
    expect(calendarNavKey(key("ArrowUp"), false, false, false)).toBeNull();
    expect(calendarNavKey(key("ArrowDown"), false, false, false)).toBeNull();
  });

  it("is on unless told otherwise", () => {
    expect(calendarNavKey(key("t"), false, false)).toBe("today");
    expect(calendarNavKey(key("j"), false, true)).toBe("next");
    expect(calendarNavKey(key("t"), false, false, true)).toBe("today");
    expect(calendarNavKey(key("C", { shiftKey: true }), false, false, true)).toBe("quick-create");
  });
});

describe("what Today and the add button say of their keys", () => {
  it("names the letters while they are on", () => {
    expect(todayKeyHint()).toEqual({ tip: "Jump to today · t", shortcuts: "t" });
    expect(createKeyHint()).toEqual({
      tip: "New event · c, or Shift+C for a quick event or task",
      shortcuts: "c",
    });
    // The rows behind the add button's arrow, as they draw the key and as they announce it.
    expect(addRowKeys("event")).toEqual({ hint: "C", shortcuts: "c" });
    expect(addRowKeys("quick")).toEqual({ hint: "⇧C", shortcuts: "Shift+C" });
  });

  it("names nothing while they are off", () => {
    expect(todayKeyHint(false)).toEqual({ tip: "Jump to today", shortcuts: undefined });
    expect(createKeyHint(false)).toEqual({ tip: "New event", shortcuts: undefined });
    expect(addRowKeys("event", false)).toBeUndefined();
    expect(addRowKeys("quick", false)).toBeUndefined();
  });

  // `c` makes an event in every view, the Agenda too, where the button makes a task.
  it("+ New task says what c makes, while there is an account and the keys are on", () => {
    expect(taskTip(true)).toBe("New task · c makes an event");
    expect(taskTip(true, false)).toBe("New task");
    expect(taskTip(false)).toBe("New task");
  });

  it("only names a key that does something", () => {
    expect(calendarNavKey(key(todayKeyHint().shortcuts!), false)).toBe("today");
    expect(calendarNavKey(key(createKeyHint().shortcuts!), false)).toBe("create");
    expect(calendarNavKey(key(addRowKeys("event")!.shortcuts), false)).toBe("create");
    expect(calendarNavKey(key("C", { shiftKey: true }), false)).toBe("quick-create");
  });
});

describe("pageKeyHint with single-key shortcuts off", () => {
  it("names the arrows only", () => {
    expect(pageKeyHint("prev", false, false)).toEqual({ glyphs: "←", shortcuts: "ArrowLeft" });
    expect(pageKeyHint("next", false, false)).toEqual({ glyphs: "→", shortcuts: "ArrowRight" });
    expect(pageKeyHint("prev", true, false)).toEqual({
      glyphs: "← or ↑",
      shortcuts: "ArrowLeft ArrowUp",
    });
    expect(pageKeyHint("next", true, false)).toEqual({
      glyphs: "→ or ↓",
      shortcuts: "ArrowRight ArrowDown",
    });
  });

  it("only names keys that page", () => {
    for (const vertical of [false, true]) {
      for (const nav of ["prev", "next"] as const) {
        for (const k of pageKeyHint(nav, vertical, false).shortcuts.split(" ")) {
          expect(calendarNavKey(key(k), false, vertical, false)).toBe(nav);
        }
      }
    }
  });
});

function undoKey(over: Partial<UndoKeyEvent> = {}): UndoKeyEvent {
  return {
    key: "z",
    code: "KeyZ",
    metaKey: false,
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: null,
    ...over,
  };
}

describe("calendarUndoKey", () => {
  it("is Ctrl+Z or Cmd+Z", () => {
    expect(calendarUndoKey(undoKey(), false)).toBe(true);
    expect(calendarUndoKey(undoKey({ ctrlKey: false, metaKey: true }), false)).toBe(true);
    // The key labelled Z, wherever the layout puts it (German, French) …
    expect(calendarUndoKey(undoKey({ code: "KeyY" }), false)).toBe(true);
    expect(calendarUndoKey(undoKey({ code: "KeyW" }), false)).toBe(true);
    // … and the physical Z key on a layout with no Latin Z.
    expect(calendarUndoKey(undoKey({ key: "я" }), false)).toBe(true);
  });

  it("is not a bare z, redo, Alt, a held key, or another key", () => {
    expect(calendarUndoKey(undoKey({ ctrlKey: false }), false)).toBe(false);
    expect(calendarUndoKey(undoKey({ shiftKey: true }), false)).toBe(false);
    expect(calendarUndoKey(undoKey({ altKey: true }), false)).toBe(false);
    expect(calendarUndoKey(undoKey({ repeat: true }), false)).toBe(false);
    expect(calendarUndoKey(undoKey({ code: "KeyY", key: "y" }), false)).toBe(false);
    expect(calendarUndoKey(undoKey({ code: "KeyZ", key: "y" }), false)).toBe(false); // German Y
  });

  it("leaves a field its own Undo, and stands down behind a dialog", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(calendarUndoKey(undoKey({ target: el(tag) }), false)).toBe(false);
    }
    expect(calendarUndoKey(undoKey({ target: el("DIV", true) }), false)).toBe(false);
    expect(calendarUndoKey(undoKey({ target: el("BUTTON") }), true)).toBe(false);
    expect(calendarUndoKey(undoKey({ target: el("BUTTON") }), false)).toBe(true);
  });
});
