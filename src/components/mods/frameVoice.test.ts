// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  startModDictation: vi.fn(),
  stopDictation: vi.fn(),
  dropDictation: vi.fn(),
  leaveDictation: vi.fn(),
  tidyDictation: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import { dictation } from "../../lib/dictation/controller";
import type { DictationEvent } from "../../lib/types";
import { FrameVoice } from "./frameVoice";
import { PageRefusal } from "./modBridge";

const pressed = (isActive: boolean) => vi.stubGlobal("navigator", { userActivation: { isActive } });
const refused = async (voice: FrameVoice, args: unknown) => {
  const e: unknown = await voice.start(args).catch((e: unknown) => e);
  expect(e).toBeInstanceOf(PageRefusal);
  return e as PageRefusal;
};

let voice: FrameVoice;
/** The frame, and whether it has the keyboard. */
const frame = document.createElement("iframe");
const around = document.createElement("button");
/** Who turns it into words. */
let hears: { company: string | null; live: boolean; checked: boolean };
/** What Rust still tells of the last one once its frame is gone. */
let late: (event: DictationEvent) => void;
const after = () => act(async () => {});

beforeEach(() => {
  let id = 0;
  hears = { company: null, live: true, checked: false };
  ipc.startModDictation.mockImplementation((_session, _again, _others, onLeft: typeof late) => {
    late = onLeft;
    return Promise.resolve({ id: ++id, ...hears });
  });
  ipc.leaveDictation.mockResolvedValue(true);
  ipc.stopDictation.mockResolvedValue(undefined);
  ipc.dropDictation.mockResolvedValue(undefined);
  ipc.tidyDictation.mockResolvedValue(undefined);
  document.body.append(frame, around);
  frame.focus();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  voice = new FrameVoice("session-1", () => frame);
  pressed(true);
});
afterEach(() => {
  dictation.drop();
  frame.remove();
  around.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("listening for a mod's text box", () => {
  it("begins for the frame that asked, and answers its number", async () => {
    expect(await voice.start({ again: null })).toEqual({ id: 1, ...hears });
    const call = expect.any(Function);
    expect(ipc.startModDictation).toHaveBeenLastCalledWith("session-1", null, false, call);
    await voice.start({ others: true });
    expect(ipc.startModDictation).toHaveBeenLastCalledWith("session-1", null, true, call);
  });

  it("never begins by itself: the user must have just pressed something", async () => {
    pressed(false);
    expect((await refused(voice, {})).code).toBe("declined");
    // Nor where the page can't tell.
    vi.stubGlobal("navigator", {});
    await refused(voice, {});
    expect(ipc.startModDictation).not.toHaveBeenCalled();
  });

  it("hands on PM's own reason", async () => {
    ipc.startModDictation.mockRejectedValue("Download a model in Settings, under Voice, first.");
    expect((await refused(voice, {})).message).toBe(
      "Download a model in Settings, under Voice, first.",
    );
  });

  it("tries again, stops and drops only what is the frame's own", async () => {
    const other = new FrameVoice("session-2", () => frame);
    await other.start({});
    await voice.start({});
    expect((await refused(voice, { again: 1 })).code).toBe("badArgs");
    expect(() => voice.stop({ id: 1, drop: true })).toThrow(PageRefusal);
    expect(() => voice.stop({ id: "2" })).toThrow(PageRefusal);
    expect(ipc.dropDictation).not.toHaveBeenCalled();

    expect(voice.stop({ id: 2, drop: false })).toBeNull();
    expect(ipc.stopDictation).toHaveBeenCalledWith(2);
    voice.stop({ id: 2, drop: false, tidy: true });
    expect(ipc.tidyDictation.mock.calls).toEqual([[2]]);
    await voice.start({ again: 2 });
    expect(ipc.startModDictation).toHaveBeenLastCalledWith(
      "session-1",
      2,
      false,
      expect.any(Function),
    );
    voice.stop({ id: 3, drop: true });
    expect(ipc.dropDictation).toHaveBeenCalledWith(3);
  });

  it("doesn't take a press in PM's own page for one in the frame", async () => {
    around.focus();
    voice.leftFrame();
    expect((await refused(voice, {})).code).toBe("declined");
    // The press that brought the keyboard into the frame is a later one.
    frame.focus();
    await voice.start({});
    expect(ipc.startModDictation).toHaveBeenCalledTimes(1);
  });

  it("doesn't take the press that opened the frame's tab for one in it", async () => {
    around.focus();
    expect((await refused(new FrameVoice("session-1", () => frame), {})).code).toBe("declined");
  });

  it("believes a press in a frame that never took the keyboard", async () => {
    around.focus();
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 6000);
    await voice.start({});
    expect(ipc.startModDictation).toHaveBeenCalledTimes(1);
  });
});

describe("when the user goes on outside the frame", () => {
  it("ends as a box in PM's own page does: at once, or with the words still to come", async () => {
    await voice.start({});
    voice.leftFrame();
    voice.leftFrame();
    expect(ipc.dropDictation.mock.calls).toEqual([[1]]);
    hears = { company: "OpenRouter", live: false, checked: false };
    await voice.start({});
    voice.leftFrame();
    expect(ipc.stopDictation.mock.calls).toEqual([[2]]);
    expect(ipc.dropDictation).toHaveBeenCalledTimes(1);
  });

  it("lets go of the model that tidies up, as the clean text has no box to go into", async () => {
    hears = { company: "OpenRouter", live: false, checked: false };
    await voice.start({});
    voice.stop({ id: 1 });
    voice.stop({ id: 1, tidy: true });
    expect(ipc.tidyDictation.mock.calls).toEqual([[1]]);
    voice.leftFrame();
    expect(ipc.dropDictation.mock.calls).toEqual([[1]]);
  });

  it("ends one that PM was still opening the microphone for", async () => {
    const begins = voice.start({});
    voice.leftFrame();
    await begins;
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
  });
});

describe("when the frame goes", () => {
  it("closes the microphone, also of one that was just being begun", async () => {
    await voice.start({});
    voice.close();
    expect(ipc.dropDictation.mock.calls).toEqual([[1]]);
    const other = new FrameVoice("session-2", () => frame);
    const begins = other.start({});
    other.close();
    await begins;
    expect(ipc.dropDictation.mock.calls).toEqual([[1], [2]]);
    expect(ipc.leaveDictation).not.toHaveBeenCalled();
  });

  it("shows what a company was still writing down in PM's own page", async () => {
    hears = { company: "OpenRouter", live: false, checked: false };
    await voice.start({});
    voice.leftFrame();
    // Still there, and hidden: whatever comes from here on would be seen by nobody.
    voice.goes();
    expect(ipc.leaveDictation.mock.calls).toEqual([[1]]);
    await after();
    expect(dictation.state().now).toMatchObject({ phase: "ending", company: "OpenRouter" });
    late({ kind: "words", done: ["Buy milk."], text: "" });
    late({ kind: "words", done: ["And eggs."], text: "" });
    late({ kind: "over", why: null, again: null });
    expect(dictation.state()).toMatchObject({ now: null, words: "Buy milk. And eggs." });
    voice.close();
    await after();
    expect(ipc.leaveDictation).toHaveBeenCalledTimes(1);
    expect(ipc.dropDictation).not.toHaveBeenCalled();
  });

  it("shows there what is still to be checked, and what the frame doesn't know how to show", async () => {
    hears = { company: null, live: true, checked: true };
    await voice.start({});
    late({ kind: "another", text: "Turn that down!" });
    expect(dictation.state()).toMatchObject({ now: null, others: { texts: ["Turn that down!"] } });
    dictation.thatWasMe();
    expect(dictation.state()).toMatchObject({ others: null, words: "Turn that down!" });
    dictation.putAway();
    voice.goes();
    await after();
    late({ kind: "words", done: ["Buy milk."], text: "" });
    late({ kind: "over", why: null, again: null });
    expect(dictation.state()).toMatchObject({ now: null, words: "Buy milk." });
  });

  it("lets it be tried again from there when it couldn't be sent", async () => {
    hears = { company: "OpenRouter", live: false, checked: false };
    await voice.start({});
    voice.close();
    late({ kind: "over", why: "No connection.", again: 1 });
    // The answer that something is to come is late, and it is over by then.
    await after();
    expect(dictation.state()).toMatchObject({
      now: null,
      unsent: { id: 1, why: "No connection." },
    });
  });

  it("has nothing to show when nothing is to come", async () => {
    ipc.leaveDictation.mockResolvedValue(false);
    hears = { company: "OpenRouter", live: false, checked: false };
    await voice.start({});
    voice.goes();
    await after();
    // The user may still come back to it, and try again what couldn't be sent.
    expect(ipc.dropDictation).not.toHaveBeenCalled();
    voice.close();
    await after();
    expect(dictation.state().now).toBeNull();
    expect(ipc.dropDictation.mock.calls).toEqual([[1]]);
  });

  it("closes the microphone of live words before it is gone", async () => {
    await voice.start({});
    voice.goes();
    expect(ipc.leaveDictation).not.toHaveBeenCalled();
    expect(ipc.dropDictation.mock.calls).toEqual([[1]]);
  });
});
