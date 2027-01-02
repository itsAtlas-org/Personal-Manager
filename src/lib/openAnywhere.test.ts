// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ takeOpenRequest: vi.fn(), onOpenRequested: vi.fn() }));
vi.mock("./ipc", () => ipc);

import { CORE_NAV } from "./nav";
import {
  acceleratorOf,
  openAction,
  openChoices,
  openCommand,
  openPlace,
  openPlaces,
  useOpenRequests,
} from "./openAnywhere";

describe("what a request does", () => {
  it.each([
    ["focus", { kind: "view", view: "focus" }],
    ["calendar", { kind: "view", view: "calendar" }],
    ["mod:atlas.pinboard", { kind: "view", view: "mod:atlas.pinboard" }],
    ["new-document", { kind: "new-document" }],
    // A tab until it became a view of Documents: a key set up then still finds the files.
    ["review", { kind: "to-review" }],
    [
      'save-link:{"url":"https://example.org/a","title":"A","text":""}',
      { kind: "save-link", page: { url: "https://example.org/a", title: "A", text: "" } },
    ],
    ['save-link:{"url":1}', null],
    ["save-link:", null],
    ["project", null],
    ["dev", null],
    ["calendar-window", null],
    ["", null],
  ])("%s", (word, wanted) => {
    expect(openAction(word, CORE_NAV)).toEqual(wanted);
  });
});

describe("what Settings offers", () => {
  it("lists every tab but the developer's, and keeps a choice whose tab is gone", () => {
    const offered = openChoices(CORE_NAV, "focus");
    expect(offered.gone).toBeNull();
    expect(offered.tabs.map((t) => t.word)).toEqual([
      "focus",
      "chat",
      "calendar",
      "mail",
      "people",
      "documents",
      "moods",
      "teach",
      "mods",
    ]);
    expect(openChoices(CORE_NAV, "mod:atlas.gone").gone?.word).toBe("mod:atlas.gone");
    expect(openChoices(CORE_NAV, "review").gone?.label).toBe("To review, in Documents");
    for (const word of ["last", "new-document", "calendar-window", "panel:upcoming"]) {
      expect(openChoices(CORE_NAV, word).gone).toBeNull();
    }
  });

  it("offers the small window as it was ticked, or with the usual pieces", () => {
    const small = (chosen: string) => openChoices(CORE_NAV, chosen).windows[0].word;
    expect(small("last")).toBe("panel:briefing+assistant");
    expect(small("panel:tasks+assistant-one")).toBe("panel:tasks+assistant-one");
  });

  it("offers the mouse pointer for the small window only", () => {
    const places = ["there", "here", "pointer"] as const;
    const kde = (target: string) => ({ places: [...places], target, go: "pointer" as const });
    expect(openPlaces(kde("panel:upcoming"))).toEqual(places);
    expect(openPlace(kde("panel:upcoming"))).toBe("pointer");
    expect(openPlaces(kde("calendar"))).toEqual(["there", "here"]);
    expect(openPlace(kde("calendar"))).toBe("here");
    expect(openPlace({ ...kde("calendar"), places: ["there", "pointer"] })).toBe("there");
  });

  it("shows the command for what is chosen", () => {
    expect(openCommand({ command: "pm" }, "calendar-window")).toBe("pm --open calendar-window");
  });
});

describe("a pressed key", () => {
  const press = (code: string, key: string, held: string[] = []) => ({
    code,
    key,
    ctrlKey: held.includes("ctrl"),
    altKey: held.includes("alt"),
    shiftKey: held.includes("shift"),
    metaKey: held.includes("meta"),
  });

  it("waits for a key that isn't a modifier", () => {
    expect(acceleratorOf(press("ControlLeft", "Control", ["ctrl"]), true)).toBeNull();
    expect(acceleratorOf(press("MetaRight", "Meta", ["meta"]), false)).toBeNull();
    expect(acceleratorOf(press("", "Unidentified"), true)).toBeNull();
  });

  it("is written in one order", () => {
    expect(acceleratorOf(press("F23", "F23", ["meta", "shift"]), true)).toBe("Shift+Super+F23");
    expect(acceleratorOf(press("Space", " ", ["alt", "ctrl"]), true)).toBe("Ctrl+Alt+Space");
  });

  it("is the letter on Windows and the place on a Mac, as each system registers it", () => {
    // The key marked A on a French keyboard sits where Q is on an English one.
    const french = press("KeyQ", "a", ["ctrl"]);
    expect(acceleratorOf(french, true)).toBe("Ctrl+KeyA");
    expect(acceleratorOf(french, false)).toBe("Ctrl+KeyQ");
  });
});

describe("collecting a request", () => {
  let asked: () => void;
  beforeEach(() => {
    ipc.takeOpenRequest.mockReset().mockResolvedValue(null);
    ipc.onOpenRequested.mockReset().mockImplementation(async (h: () => void) => {
      asked = h;
      return () => {};
    });
  });
  afterEach(cleanup);

  it("waits for the page to be past its locks, then collects at once and at every new one", async () => {
    const open = vi.fn();
    ipc.takeOpenRequest.mockResolvedValueOnce("calendar");
    const { rerender } = renderHook(({ ready }) => useOpenRequests(ready, open), {
      initialProps: { ready: false },
    });
    await act(async () => {});
    expect(ipc.takeOpenRequest).not.toHaveBeenCalled();
    rerender({ ready: true });
    await act(async () => {});
    expect(open.mock.calls).toEqual([["calendar"]]);
    // Told of one that Rust has already seen to (a window of its own): nothing to do here.
    await act(async () => asked());
    expect(open).toHaveBeenCalledTimes(1);
    ipc.takeOpenRequest.mockResolvedValueOnce("focus");
    await act(async () => asked());
    expect(open).toHaveBeenLastCalledWith("focus");
  });
});
