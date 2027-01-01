// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Voice, "Only my voice": the six sentences, and that the microphone is never open without the page
// saying so.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  beginLearningVoice: vi.fn(),
  dropDictation: vi.fn(),
  endLearningVoice: vi.fn(),
  forgetMyVoice: vi.fn(),
  installOwnVoice: vi.fn(),
  readSentence: vi.fn(),
  removeOwnVoice: vi.fn(),
  sentenceRead: vi.fn(),
  setOnlyMyVoice: vi.fn(),
  setVoiceLearning: vi.fn(),
  stopDictation: vi.fn(),
  stopVoice: vi.fn(),
  voiceStatus: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import type { DictationEvent, SentenceRead, VoiceStatus } from "../../lib/types";
import { VoiceOwn } from "./VoiceOwn";

const MB = 1024 * 1024;
const ownVoice = {
  id: "o-1",
  name: "CAM++",
  maker: "3D-Speaker",
  page: "https://example.com/model",
  licence: { name: "Apache 2.0", url: "https://example.com/l", open: true, summary: "Open." },
  bytes: 27 * MB,
  here: 27 * MB,
  whole: true,
};
const status = (over: Partial<VoiceStatus> = {}) =>
  ({
    ownVoice,
    knowsVoice: false,
    onlyMe: false,
    learns: true,
    learned: 0,
    job: null,
    ...over,
  }) as VoiceStatus;

const run = vi.fn((what: () => Promise<VoiceStatus>) => void what());
const open = (over: Partial<VoiceStatus> = {}) =>
  render(<VoiceOwn status={status(over)} run={run} trouble={null} />);
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => act(async () => void fireEvent.click(button(name)));
const toggle = (name = "Leave out what others say") =>
  screen.getByRole("switch", { name }) as HTMLButtonElement;
const shows = (text: string | RegExp) => screen.queryByText(text) !== null;

/** What Rust sends about the microphone that was opened last. */
let say: (event: DictationEvent) => Promise<void>;
const read = async (how: SentenceRead | null, why: string | null = null) => {
  await say({ kind: "open" });
  expect(shows("Listening")).toBe(true);
  const name = screen.queryByRole("button", { name: "Done" }) ? "Done" : "Next sentence";
  const stopped = ipc.stopDictation.mock.calls.length;
  await press(name);
  expect(ipc.stopDictation).toHaveBeenCalledTimes(stopped + 1);
  ipc.sentenceRead.mockResolvedValueOnce(how);
  await say({ kind: "over", why, again: null });
};
const begin = async () => {
  open();
  await press("Teach PM your voice");
  expect(ipc.readSentence).not.toHaveBeenCalled();
  await press("Start reading");
};

beforeEach(() => {
  vi.clearAllMocks();
  let id = 0;
  for (const call of Object.values(ipc)) call.mockResolvedValue(undefined);
  ipc.readSentence.mockImplementation((on: (event: DictationEvent) => void) => {
    say = (event) => act(async () => on(event));
    return Promise.resolve(++id);
  });
});
afterEach(cleanup);

describe("Only my voice", () => {
  it("learns from six sentences, one after the other", async () => {
    await begin();
    for (let n = 1; n <= 6; n += 1) {
      expect(ipc.readSentence).toHaveBeenCalledTimes(n);
      expect(shows(`Sentence ${n} of 6`)).toBe(true);
      await read(n < 6 ? "next" : "learned");
    }
    expect(shows(/^PM knows your voice now/)).toBe(true);
    expect(ipc.readSentence).toHaveBeenCalledTimes(6);
    expect(ipc.voiceStatus).toHaveBeenCalled();
    expect(ipc.endLearningVoice).toHaveBeenCalledOnce();
  });

  it("has a sentence read again that was too short, and learns nothing from two people", async () => {
    await begin();
    await read("next");
    await read("short");
    expect(shows(/heard too little/)).toBe(true);
    expect(shows("Sentence 2 of 6")).toBe(true);
    // The microphone is closed until they say so.
    expect(ipc.readSentence).toHaveBeenCalledTimes(2);
    await press("Read it again");
    // The microphone went away: the same one again.
    await read(null, "Your microphone is gone.");
    expect(shows("Your microphone is gone.")).toBe(true);
    await press("Read it again");
    await read("mixed");
    expect(shows(/learned nothing/)).toBe(true);
    // From the beginning, where PM asks who it is.
    expect(button("Teach PM your voice")).toBeTruthy();
    expect(ipc.readSentence).toHaveBeenCalledTimes(4);
  });

  it("opens the microphone again only after a press", async () => {
    await begin();
    await say({ kind: "open" });
    ipc.sentenceRead.mockResolvedValueOnce("next");
    const why = "PM stopped listening: nothing was said for a minute.";
    await say({ kind: "over", why, again: null });
    expect(shows(why) && shows("Sentence 2 of 6")).toBe(true);
    expect(ipc.readSentence).toHaveBeenCalledTimes(1);
    await press("Start reading");
    expect(ipc.readSentence).toHaveBeenCalledTimes(2);
  });

  it("doesn't listen behind another window", async () => {
    const front = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    await begin();
    await say({ kind: "open" });
    // The system's question whether PM may use the microphone.
    await say({ kind: "level", level: 0 });
    clock.mockReturnValue(20_000);
    await say({ kind: "level", level: 0.3 });
    expect(ipc.dropDictation).not.toHaveBeenCalled();
    clock.mockReturnValue(21_000);
    await say({ kind: "level", level: 0 });
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    ipc.sentenceRead.mockResolvedValueOnce(null);
    await say({ kind: "over", why: null, again: null });
    expect(shows("PM stopped listening, because another window was in front.")).toBe(true);
    expect(shows(/^Read each sentence aloud|^Sentence 1 of 6/)).toBe(true);
    front.mockRestore();
    clock.mockRestore();
  });

  it("is over when PM won't hear another sentence", async () => {
    await begin();
    ipc.readSentence.mockRejectedValueOnce("That took a while.");
    await read("next");
    expect(shows("That took a while.")).toBe(true);
    expect(button("Teach PM your voice")).toBeTruthy();
  });

  it("begins anew after PM has locked", async () => {
    await begin();
    await say({ kind: "open" });
    ipc.sentenceRead.mockResolvedValueOnce(null);
    await say({ kind: "over", why: null, again: null });
    expect(shows("PM stopped listening. Begin again.")).toBe(true);
    expect(button("Teach PM your voice")).toBeTruthy();
  });

  it("closes the microphone and forgets the sentences when it is left", async () => {
    await begin();
    await say({ kind: "open" });
    await press("Cancel");
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    expect(ipc.endLearningVoice).toHaveBeenCalledOnce();
    await press("Teach PM your voice");
    await press("Start reading");
    cleanup();
    expect(ipc.dropDictation).toHaveBeenLastCalledWith(2);
    expect(ipc.endLearningVoice).toHaveBeenCalledTimes(2);
  });

  it("closes one that opens after the page was left", async () => {
    let opened: (id: number) => void = () => {};
    ipc.readSentence.mockImplementationOnce(() => new Promise<number>((r) => (opened = r)));
    await begin();
    await press("Cancel");
    await act(async () => opened(7));
    expect(ipc.dropDictation).toHaveBeenCalledWith(7);
  });

  it("says why when somebody didn't show who they are", async () => {
    ipc.beginLearningVoice.mockRejectedValue("You didn't confirm that it's you.");
    open();
    await press("Teach PM your voice");
    expect(shows("You didn't confirm that it's you.")).toBe(true);
    expect(screen.queryByRole("button", { name: "Start reading" })).toBeNull();
  });

  it("can be turned on only with a voice and the model, and always off", async () => {
    open();
    expect(toggle().disabled).toBe(true);
    cleanup();
    const gone = { ...ownVoice, here: 0, whole: false };
    // As on a computer that got the voice from the phone.
    open({ knowsVoice: true, ownVoice: gone });
    expect(toggle().disabled && shows(/needs the small model below/)).toBe(true);
    cleanup();
    open({ knowsVoice: true, ownVoice: gone, onlyMe: true });
    expect(shows(/can’t listen to you/)).toBe(true);
    await act(async () => void fireEvent.click(toggle()));
    expect(ipc.setOnlyMyVoice).toHaveBeenCalledWith(false);
  });

  it("goes on learning a voice it knows, until that is turned off", async () => {
    open();
    expect(screen.queryByRole("switch", { name: "Keep learning my voice" })).toBeNull();
    cleanup();
    open({ knowsVoice: true, learned: 12 });
    expect(shows(/So far from 12 things you said/)).toBe(true);
    await act(async () => void fireEvent.click(toggle("Keep learning my voice")));
    expect(ipc.setVoiceLearning).toHaveBeenCalledWith(false);
  });

  it("asks before it forgets the voice", async () => {
    open({ knowsVoice: true, onlyMe: true });
    await press("Forget my voice");
    expect(ipc.forgetMyVoice).not.toHaveBeenCalled();
    const asks = within(screen.getByRole("dialog"));
    await act(async () => void fireEvent.click(asks.getByRole("button", { name: "Forget it" })));
    expect(ipc.forgetMyVoice).toHaveBeenCalledOnce();
  });

  it("forgets the voice without the model too, and says that it stays when that goes", async () => {
    open({ knowsVoice: true });
    await press("Remove CAM++");
    expect(shows(/stays until you press “Forget my voice”/)).toBe(true);
    cleanup();
    open({ knowsVoice: true, ownVoice: { ...ownVoice, here: 0, whole: false } });
    expect(screen.queryByRole("button", { name: "Read the sentences again" })).toBeNull();
    expect(button("Forget my voice")).toBeTruthy();
  });
});
