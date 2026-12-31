// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Meeting, VoiceStatus, VoiceWeights } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  deleteMeeting: vi.fn(),
  deleteMeetingSound: vi.fn(),
  saveMeetingSound: vi.fn(),
  startMeeting: vi.fn(),
  stopMeeting: vi.fn(),
  writeMeeting: vi.fn(),
  voiceStatus: vi.fn(),
  installSpeakers: vi.fn(),
  removeSpeakers: vi.fn(),
  stopVoice: vi.fn(),
  meetingStatus: vi.fn(),
  meetingsOn: vi.fn(),
  voiceInputOn: vi.fn(),
  onMeeting: vi.fn(),
  meetingPill: vi.fn(),
  setMeetingPill: vi.fn(),
  onMeetingPill: vi.fn(),
  onModsChanged: vi.fn(),
  onVoiceInputChanged: vi.fn(),
}));
const openReaderById = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../lib/reader", () => ({ useReader: () => ({ openReaderById }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save }));

import { clock, offerMeetingsTab, showMeeting } from "../../lib/recording";
import { MeetingsView } from "./MeetingsView";
import { RecordingSign } from "./RecordingSign";

const NONE: Meeting = {
  stage: "none",
  title: "",
  seconds: 0,
  behind: 0,
  level: 0,
  heard: 0,
  computer: { is: "off" },
  words: [],
  saying: [],
  why: null,
  document: null,
  sound: false,
};
const RECORDING: Meeting = {
  ...NONE,
  stage: "recording",
  title: "The garden",
  seconds: 754,
  level: 0.2,
  computer: { is: "heard" },
  words: [{ who: null, text: "Good morning." }],
  saying: [{ who: null, text: "Shall we" }],
};
const MB = 1024 * 1024;
const SPEAKERS: VoiceWeights = {
  id: "s-1",
  name: "Tells voices apart",
  maker: "A maker",
  page: "https://example.com/model",
  licence: { name: "Open", url: "https://example.com/l", open: true, summary: "Free." },
  bytes: 100 * MB,
  here: 0,
  whole: false,
};
const READY = { by: "here", ready: true, job: null, speakers: SPEAKERS } as unknown as VoiceStatus;
const downloading = (here: number): VoiceStatus => ({
  ...READY,
  job: {
    kind: "install",
    model: "s-1",
    phase: "model",
    here,
    of: 100 * MB,
    heard: "",
    stopping: false,
  },
});

/** What Record asks for when nothing was changed. */
const AS = {
  name: "",
  keepSound: false,
  summary: false,
  speakers: true,
  computer: true,
  headphones: false,
};

const view = (backgroundModel: string | null = "a-model", onOpenVoice = vi.fn()) =>
  render(<MeetingsView backgroundModel={backgroundModel} onOpenVoice={onOpenVoice} />);
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.clearAllMocks();
  ipc.voiceStatus.mockResolvedValue(READY);
  ipc.meetingStatus.mockResolvedValue(NONE);
  ipc.meetingsOn.mockResolvedValue(true);
  ipc.meetingPill.mockResolvedValue({ on: false, words: false, stays: true });
  for (const on of [ipc.onMeeting, ipc.onMeetingPill, ipc.onModsChanged, ipc.onVoiceInputChanged])
    on.mockResolvedValue(() => {});
  showMeeting(NONE);
});
afterEach(() => {
  cleanup();
  showMeeting(null);
});

describe("the Meetings tab", () => {
  it("asks for no more than both sides of a call, and always says to tell the others", async () => {
    ipc.startMeeting.mockResolvedValue(RECORDING);
    view();
    expect(screen.getByText(/Tell everyone first that you are recording/)).toBeTruthy();
    await screen.findByText("It is written down on this computer.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "The garden" } });
    fireEvent.click(button("Record"));
    expect(ipc.startMeeting).toHaveBeenCalledWith({ ...AS, name: "The garden" });
    expect(await screen.findByText("12:34")).toBeTruthy();
    expect(screen.getByText("Good morning.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record" })).toBeNull();
  });

  it("writes a summary and keeps the sound only when both are asked for", async () => {
    ipc.startMeeting.mockResolvedValue(RECORDING);
    view();
    expect(screen.getByText("a-model reads all of the words for it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Write a summary too" }));
    fireEvent.click(screen.getByRole("switch", { name: "Keep the sound" }));
    fireEvent.click(button("Record"));
    await waitFor(() =>
      expect(ipc.startMeeting).toHaveBeenCalledWith({ ...AS, keepSound: true, summary: true }),
    );
  });

  it("records the microphone alone when the user wants that", async () => {
    ipc.startMeeting.mockResolvedValue({ ...RECORDING, computer: { is: "off" } });
    view();
    fireEvent.click(screen.getByRole("switch", { name: "Record what this computer plays too" }));
    fireEvent.click(button("Record"));
    await waitFor(() => expect(ipc.startMeeting).toHaveBeenCalledWith({ ...AS, computer: false }));
    expect(await screen.findByText("PM records your microphone.")).toBeTruthy();
  });

  it("asks about headphones only while the computer's sound is recorded, and never assumes them", async () => {
    ipc.startMeeting.mockResolvedValue(RECORDING);
    view();
    const headphones = () => screen.queryByRole("switch", { name: "I wear headphones" });
    expect(headphones()!.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(headphones()!);
    const computer = screen.getByRole("switch", { name: "Record what this computer plays too" });
    fireEvent.click(computer);
    expect(headphones()).toBeNull();
    fireEvent.click(computer);
    expect(headphones()!.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(button("Record"));
    await waitFor(() => expect(ipc.startMeeting).toHaveBeenCalledWith({ ...AS, headphones: true }));
  });

  it("doesn't speak of headphones when the microphone is alone", async () => {
    ipc.startMeeting.mockResolvedValue({ ...RECORDING, computer: { is: "off" } });
    view();
    fireEvent.click(screen.getByRole("switch", { name: "I wear headphones" }));
    fireEvent.click(screen.getByRole("switch", { name: "Record what this computer plays too" }));
    fireEvent.click(button("Record"));
    await waitFor(() => expect(ipc.startMeeting).toHaveBeenCalledWith({ ...AS, computer: false }));
  });

  it("says who spoke unless the user doesn't want that, and what it takes", async () => {
    ipc.startMeeting.mockResolvedValue(RECORDING);
    view();
    const say = screen.getByRole("switch", { name: "Say who spoke" });
    expect(await screen.findByText("Tell each voice apart")).toBeTruthy();
    expect(screen.getByText("You, and Others for everybody this computer plays.")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Record what this computer plays too" }));
    expect(screen.getByText(/so PM needs the model below for that\./)).toBeTruthy();
    fireEvent.click(say);
    expect(screen.queryByText("Tell each voice apart")).toBeNull();
    fireEvent.click(button("Record"));
    await waitFor(() =>
      expect(ipc.startMeeting).toHaveBeenCalledWith({ ...AS, speakers: false, computer: false }),
    );
  });

  it("fetches the model that tells voices apart, and takes it away again after a question", async () => {
    ipc.installSpeakers.mockResolvedValue(downloading(0));
    ipc.stopVoice.mockResolvedValue({ ...READY, speakers: { ...SPEAKERS, here: 25 * MB } });
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Download 100 MB" }));
    ipc.voiceStatus.mockResolvedValue(downloading(25 * MB));
    const progress = await screen.findByRole("progressbar", { name: "Downloading the model" });
    await waitFor(() => expect(progress.getAttribute("aria-valuetext")).toBe("25 MB of 100 MB"));
    fireEvent.click(button("Stop"));
    // What has come can go too.
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(screen.getByText(/It frees 25 MB\./)).toBeTruthy();
    fireEvent.click(button("Cancel"));
    const whole = { ...SPEAKERS, here: 100 * MB, whole: true };
    ipc.installSpeakers.mockResolvedValue({ ...READY, speakers: whole });
    ipc.voiceStatus.mockResolvedValue({ ...READY, speakers: whole });
    fireEvent.click(await screen.findByRole("button", { name: "Go on" }));
    expect(await screen.findByText(/a label for each voice, such as Speaker 1/)).toBeTruthy();

    ipc.removeSpeakers.mockResolvedValue(READY);
    ipc.voiceStatus.mockResolvedValue(READY);
    fireEvent.click(button("Remove the model"));
    expect(ipc.removeSpeakers).not.toHaveBeenCalled();
    fireEvent.click(button("Remove"));
    expect(await screen.findByRole("button", { name: "Download 100 MB" })).toBeTruthy();
    expect(ipc.startMeeting).not.toHaveBeenCalled();
  });

  it("says how the download went wrong, and nothing of what another page did", async () => {
    const wrong = (trouble: string, troubleWith: string) => ({ ...READY, trouble, troubleWith });
    ipc.voiceStatus.mockResolvedValue(wrong("From another page.", "m-1"));
    ipc.installSpeakers.mockResolvedValue(downloading(0));
    view();
    const download = await screen.findByRole("button", { name: "Download 100 MB" });
    expect(screen.queryByRole("alert")).toBeNull();
    ipc.voiceStatus.mockResolvedValue(wrong("The disk is full.", SPEAKERS.id));
    fireEvent.click(download);
    expect((await screen.findByRole("alert")).textContent).toBe("The disk is full.");
  });

  it("says what its download waits for", async () => {
    const other = downloading(0);
    ipc.voiceStatus.mockResolvedValue({ ...other, job: { ...other.job!, model: "m-1" } });
    view();
    expect(await screen.findByText(/PM is busy with a speech model/)).toBeTruthy();
    expect(button("Download 100 MB").matches(":disabled")).toBe(true);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows how far it is with the voices", () => {
    showMeeting({ ...RECORDING, stage: "voices", behind: 377 });
    view();
    const progress = screen.getByRole("progressbar", { name: "Telling the voices apart…" });
    expect(progress.getAttribute("aria-valuetext")).toBe("6:17 of 12:34");
    expect(screen.queryByText("Good morning.")).toBeNull();
    expect(button("Delete")).toBeTruthy();
  });

  it("offers the pill before a recording and during one, and the words in it only with it", async () => {
    view();
    const pill = "Show a floating pill while recording";
    const press = (name: string) => fireEvent.click(screen.getByRole("switch", { name }));
    ipc.setMeetingPill.mockResolvedValue(undefined);
    expect((await screen.findByRole("switch", { name: pill })).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.queryByRole("switch", { name: "Show the words in it" })).toBeNull();
    press(pill);
    expect(ipc.setMeetingPill).toHaveBeenLastCalledWith(true, false);
    press("Show the words in it");
    expect(ipc.setMeetingPill).toHaveBeenLastCalledWith(true, true);
    act(() => showMeeting(RECORDING));
    expect(await screen.findByRole("switch", { name: pill })).toBeTruthy();
    // It was hidden in its own window.
    const told = ipc.onMeetingPill.mock.lastCall![0];
    await act(() => told({ on: false, words: true, stays: true }));
    expect(screen.getByRole("switch", { name: pill }).getAttribute("aria-checked")).toBe("false");
  });

  it("says so when the desktop won't keep the pill above, and when the choice wasn't kept", async () => {
    ipc.meetingPill.mockResolvedValue({ on: false, words: false, stays: false });
    ipc.setMeetingPill.mockRejectedValue("PM couldn't save this: the disk is full");
    view();
    expect(
      await screen.findByText(/Your desktop doesn’t let apps keep a window above/),
    ).toBeTruthy();
    const pill = screen.getByRole("switch", { name: "Show a floating pill while recording" });
    fireEvent.click(pill);
    expect((await screen.findByRole("alert")).textContent).toContain("the disk is full");
    expect(pill.getAttribute("aria-checked")).toBe("false");
  });

  it("says whether the others in a call are heard", () => {
    showMeeting(RECORDING);
    view();
    // One short sound there says nothing about a call on other headphones.
    expect(screen.getByText(/^PM records your microphone and what plays/).textContent).toContain(
      "A call on other ones is missing.",
    );
    act(() => showMeeting({ ...RECORDING, computer: { is: "quiet" } }));
    const quiet = screen.getByText(/This computer hasn’t played anything yet\./);
    expect(quiet.textContent).toContain("choose the same in the call and in your sound settings.");
    expect(quiet.textContent).not.toContain("System Settings");
    act(() => showMeeting({ ...RECORDING, computer: { is: "trouble", why: "No sound server." } }));
    expect(
      screen.getByText(/the others in an online call are missing. No sound server\./),
    ).toBeTruthy();
  });

  it("says where a Mac lets PM hear them, which otherwise gives silence", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    showMeeting({ ...RECORDING, computer: { is: "quiet" } });
    view();
    const quiet = screen.getByText(/Screen & System Audio Recording\./);
    // There PM hears every output.
    expect(quiet.textContent).not.toContain("sound settings");
    act(() => showMeeting({ ...RECORDING, computer: { is: "heard" } }));
    expect(
      screen.getByText("PM records your microphone and what this computer plays."),
    ).toBeTruthy();
    platform.mockRestore();
  });

  it("says what keeps a recording going that nobody stops", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    view();
    fireEvent.click(button("What does PM record?"));
    expect(screen.getByText(/anything else with speech in it, counts as somebody/)).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("offers no summary without a model for it", () => {
    view(null);
    const summary = screen.getByRole("switch", { name: "Write a summary too" });
    expect((summary as HTMLButtonElement).disabled).toBe(true);
  });

  it("says which company the sound goes to, or that a speech model is missing", async () => {
    ipc.voiceStatus.mockResolvedValue({ ...READY, by: "openai", ready: false });
    const { unmount } = view();
    expect(await screen.findByText("The sound goes to OpenAI, which writes it down.")).toBeTruthy();
    expect((button("Record") as HTMLButtonElement).disabled).toBe(false);
    unmount();

    ipc.voiceStatus.mockResolvedValue({ ...READY, ready: false });
    const onOpenVoice = vi.fn();
    view("a-model", onOpenVoice);
    fireEvent.click(await screen.findByRole("button", { name: "Choose one" }));
    expect(onOpenVoice).toHaveBeenCalled();
    expect((button("Record") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows what is wrong when it can't begin", async () => {
    ipc.startMeeting.mockRejectedValue("PM finds no microphone.");
    view();
    fireEvent.click(button("Record"));
    expect((await screen.findByRole("alert")).textContent).toBe("PM finds no microphone.");
    expect(button("Record")).toBeTruthy();
  });

  it("deletes a recording only after a question", async () => {
    ipc.deleteMeeting.mockResolvedValue(NONE);
    showMeeting(RECORDING);
    view();
    fireEvent.click(button("Delete"));
    expect(ipc.deleteMeeting).not.toHaveBeenCalled();
    fireEvent.click(button("Delete it"));
    expect(await screen.findByRole("button", { name: "Record" })).toBeTruthy();
    expect(ipc.deleteMeeting).toHaveBeenCalledTimes(1);
  });

  it("says when the words are late, and what is in the way instead", () => {
    showMeeting({ ...RECORDING, behind: 95 });
    view();
    expect(screen.getByText("1:35")).toBeTruthy();
    act(() => showMeeting({ ...RECORDING, behind: 95, why: "The words have to wait." }));
    expect(screen.queryByText("1:35")).toBeNull();
    expect(screen.getByText("The words have to wait.")).toBeTruthy();
  });

  it("opens the document, and offers the next recording once nothing is left to decide", async () => {
    save.mockResolvedValue("/somewhere/The garden.wav");
    const done: Meeting = { ...RECORDING, stage: "done", title: "9:30 / us", document: 7 };
    ipc.saveMeetingSound.mockResolvedValue(done);
    showMeeting({ ...done, sound: true });
    view();
    fireEvent.click(button("Open it"));
    expect(openReaderById).toHaveBeenCalledWith(7);
    expect(screen.queryByRole("button", { name: "Record" })).toBeNull();

    fireEvent.click(button("Save the sound…"));
    expect(await screen.findByRole("button", { name: "Record" })).toBeTruthy();
    expect(save.mock.calls[0]![0].defaultPath).toBe("9-30 - us.wav");
    expect(ipc.saveMeetingSound).toHaveBeenCalledWith("/somewhere/The garden.wav");
  });

  it("offers to go on with one that was cut short", async () => {
    const stuck: Meeting = { ...RECORDING, stage: "stuck", why: "PM closed." };
    ipc.writeMeeting.mockImplementation(() => {
      // Rust tells how it goes, and that can be ahead of the answer.
      act(() => showMeeting({ ...RECORDING, stage: "writing", behind: 754 }));
      return Promise.resolve(stuck);
    });
    showMeeting(stuck);
    view();
    await act(async () => fireEvent.click(button("Write it down")));
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("0:00 of 12:34");
    expect(button("Delete")).toBeTruthy();
  });

  it("can't delete what is becoming a document", () => {
    showMeeting({ ...RECORDING, stage: "saving" });
    view();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });
});

describe("the recording sign", () => {
  it("is there only while PM records, with a way to stop and to the tab", async () => {
    let tell: (m: Meeting) => void = () => {};
    ipc.onMeeting.mockImplementation((handler: (m: Meeting) => void) => {
      tell = handler;
      return Promise.resolve(() => {});
    });
    ipc.stopMeeting.mockResolvedValue({ ...RECORDING, stage: "writing" });
    const open = vi.fn();
    const takeBack = offerMeetingsTab(open);
    render(<RecordingSign />);
    // What PM's end left behind is asked for as soon as the mod runs.
    await waitFor(() => expect(ipc.meetingStatus).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();

    act(() => tell(RECORDING));
    fireEvent.click(button("Recording 12:34"));
    expect(open).toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("PM is recording a meeting");
    fireEvent.click(button("Stop"));
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
    expect(ipc.stopMeeting).toHaveBeenCalledTimes(1);
    takeBack();
  });

  it("asks again when another vault may be open", async () => {
    let changed: () => void = () => {};
    ipc.onVoiceInputChanged.mockImplementation((handler: () => void) => {
      changed = handler;
      return Promise.resolve(() => {});
    });
    render(<RecordingSign />);
    await waitFor(() => expect(ipc.meetingStatus).toHaveBeenCalledTimes(1));
    ipc.meetingStatus.mockResolvedValue(RECORDING);
    act(() => changed());
    await waitFor(() => expect(button("Stop")).toBeTruthy());
  });

  it("counts in minutes, then in hours", () => {
    expect([0, 59.9, 60, 3727].map(clock)).toEqual(["0:00", "0:59", "1:00", "1:02:07"]);
  });
});
