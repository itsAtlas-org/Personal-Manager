// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callFailed,
  callTook,
  framesOf,
  handOver,
  pageBroke,
  screenIs,
  sendNotesWith,
  watchThisWindow,
  type PageNote,
} from "./ownRecord";

let sent: PageNote[][] = [];

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  sendNotesWith((notes) => {
    sent.push(notes);
    return Promise.resolve();
  });
  screenIs("mail");
});
afterEach(() => {
  handOver();
  vi.useRealTimers();
});

describe("what a window notices for PM's own record", () => {
  it("hands failures over together, a little later, with the tab they were on", () => {
    callFailed("list_mail", "no such file");
    callFailed("list_tasks", new Error("locked"));
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual([
      [
        { kind: "failed", what: "list_mail", words: "no such file", screen: "mail" },
        { kind: "failed", what: "list_tasks", words: "locked", screen: "mail" },
      ],
    ]);
  });

  it("notes a slow answer, but not one that streams or waits for the person", () => {
    callTook("list_mail", 999, false);
    callTook("send_message", 9000, true);
    callTook("pick_vcard_and_preview", 9000, false);
    callTook("link_google_mail", 9000, false);
    callTook("list_mail", 1200.4, false);
    handOver();
    expect(sent.flat()).toEqual([{ kind: "slow", what: "list_mail", ms: 1200, screen: "mail" }]);
  });

  it("stops at fifty: one fault over and over must not fill the record", () => {
    for (let i = 0; i < 80; i++) callFailed("list_mail", "no");
    handOver();
    expect(sent.flat()).toHaveLength(50);
  });

  it("names a mod of Atlas's and no other", () => {
    for (const view of ["mod:atlas.travel", "mod:me.my-diary"]) {
      screenIs(view);
      callFailed("mod_call", "no");
    }
    handOver();
    expect(sent.flat().map((n) => n.screen)).toEqual(["atlas.travel", "mod"]);
  });

  it("takes the place out of a stack of either engine, and never the message", () => {
    expect(
      framesOf(
        "TypeError: Ada's letter.js:1:1 is not a function\n    at render (tauri://localhost/assets/App-x1.js:3:44)\n    at http://localhost:1420/src/App.tsx?t=1:9:2",
      ),
    ).toBe("render@App-x1.js:3:44 App.tsx:9:2");
    expect(framesOf("$e@tauri://localhost/assets/index-a.js:1:20\n[native code]")).toBe(
      "$e@index-a.js:1:20",
    );
    expect(framesOf(undefined)).toBe("");
  });

  it("puts what an error said only in its words", () => {
    const error = new RangeError("Ada's letter is too long");
    pageBroke(error);
    pageBroke({ odd: true });
    handOver();
    const [named, odd] = sent.flat();
    expect(named).toMatchObject({ kind: "page", what: "RangeError", words: error.message });
    expect(named.place).not.toContain("Ada");
    expect(odd).toMatchObject({ kind: "page", what: "error", words: "" });
  });

  it("knows when the window stood still, and that a computer that slept isn't that", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    watchThisWindow("mail");
    const tick = (took: number) => {
      now += took;
      vi.advanceTimersByTime(1000);
    };
    tick(1000);
    tick(1300);
    tick(4000);
    tick(3_600_000);
    // Hidden for a moment: its clock is slow then.
    document.dispatchEvent(new Event("visibilitychange"));
    tick(9000);
    tick(1000);
    handOver();
    expect(sent.flat()).toEqual([{ kind: "froze", what: "window", ms: 3000, screen: "mail" }]);
  });
});
