// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  startModDictation: vi.fn(),
  stopDictation: vi.fn(),
  dropDictation: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import { FrameVoice } from "./frameVoice";
import { PageRefusal } from "./modBridge";

const pressed = (isActive: boolean) => vi.stubGlobal("navigator", { userActivation: { isActive } });
const refused = async (voice: FrameVoice, args: unknown) => {
  const e: unknown = await voice.start(args).catch((e: unknown) => e);
  expect(e).toBeInstanceOf(PageRefusal);
  return e as PageRefusal;
};

let voice: FrameVoice;
beforeEach(() => {
  let id = 0;
  ipc.startModDictation.mockImplementation(() =>
    Promise.resolve({ id: ++id, company: null, live: true }),
  );
  ipc.stopDictation.mockResolvedValue(undefined);
  ipc.dropDictation.mockResolvedValue(undefined);
  voice = new FrameVoice("session-1");
  pressed(true);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("listening for a mod's text box", () => {
  it("begins for the frame that asked, and answers its number", async () => {
    expect(await voice.start({ again: null })).toEqual({ id: 1, company: null, live: true });
    expect(ipc.startModDictation).toHaveBeenCalledWith("session-1", null);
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
    const other = new FrameVoice("session-2");
    await other.start({});
    await voice.start({});
    expect((await refused(voice, { again: 1 })).code).toBe("badArgs");
    expect(() => voice.stop({ id: 1, drop: true })).toThrow(PageRefusal);
    expect(() => voice.stop({ id: "2" })).toThrow(PageRefusal);
    expect(ipc.dropDictation).not.toHaveBeenCalled();

    expect(voice.stop({ id: 2, drop: false })).toBeNull();
    expect(ipc.stopDictation).toHaveBeenCalledWith(2);
    await voice.start({ again: 2 });
    expect(ipc.startModDictation).toHaveBeenLastCalledWith("session-1", 2);
    voice.stop({ id: 3, drop: true });
    expect(ipc.dropDictation).toHaveBeenCalledWith(3);
  });
});
