// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./lib/types";

const ipc = vi.hoisted(() => ({
  meetingStatus: vi.fn(),
  meetingsOn: vi.fn(),
  voiceInputOn: vi.fn(),
  stopMeeting: vi.fn(),
  meetingPill: vi.fn(),
  setMeetingPill: vi.fn(),
  showInMainWindow: vi.fn(),
  onMeeting: vi.fn(),
  onMeetingPill: vi.fn(),
  onModsChanged: vi.fn(),
  onVoiceInputChanged: vi.fn(),
}));
vi.mock("./lib/ipc", async (real) => ({ ...(await real<object>()), ...ipc }));

import { showMeeting } from "./lib/recording";
import { PillRoot } from "./PillRoot";

const RECORDING: Meeting = {
  stage: "recording",
  title: "The garden",
  seconds: 754,
  behind: 0,
  level: 0,
  heard: 0.6,
  computer: { is: "heard" },
  words: [
    { who: "You", text: "Good morning." },
    { who: "You", text: "How are you?" },
  ],
  saying: [{ who: "Others", text: "Fine, and" }],
  why: null,
  document: null,
  sound: false,
};

const open = async (words = false) => {
  ipc.meetingPill.mockResolvedValue({ on: true, words, stays: true });
  const { container } = render(<PillRoot />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /the words/ })).toHaveProperty("disabled", false),
  );
  return container;
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.meetingStatus.mockResolvedValue(RECORDING);
  ipc.meetingsOn.mockResolvedValue(true);
  ipc.setMeetingPill.mockResolvedValue(undefined);
  ipc.showInMainWindow.mockResolvedValue(undefined);
  for (const on of [ipc.onMeeting, ipc.onMeetingPill, ipc.onModsChanged, ipc.onVoiceInputChanged])
    on.mockResolvedValue(() => {});
  showMeeting(RECORDING);
});
afterEach(() => {
  cleanup();
  showMeeting(null);
});

describe("the pill while PM records", () => {
  it("moves with what PM hears, the others in a call too, and is still when it's quiet", async () => {
    const container = await open();
    const wave = () => container.querySelector(".pm-wave")!;
    // The microphone alone hears nothing here.
    expect(wave().hasAttribute("data-hears")).toBe(true);
    act(() => showMeeting({ ...RECORDING, heard: 0.05 }));
    expect(wave().hasAttribute("data-hears")).toBe(false);
  });

  it("says it when nothing comes from the microphone", async () => {
    const container = await open();
    const why = "Nothing comes from the microphone.";
    act(() => showMeeting({ ...RECORDING, heard: 0, why }));
    expect(screen.getByTitle(why).textContent).toBe(why);
    expect(container.querySelector(".pm-wave")).toBeNull();
  });

  it("shows the words only when they are asked for", async () => {
    await open();
    expect(screen.queryByText(/Good morning\./)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the words" }));
    expect(ipc.setMeetingPill).toHaveBeenCalledWith(true, true);
    const line = (text: RegExp) => screen.getByText(text).textContent;
    expect(line(/Good morning/)).toBe("You Good morning.");
    // Whoever goes on isn't named again.
    expect(line(/How are you/)).toBe("How are you?");
    expect(line(/Fine, and/)).toBe("Others Fine, and");
    act(() => showMeeting({ ...RECORDING, words: [], saying: [] }));
    expect(screen.getByText("The words appear here as they are said.")).toBeTruthy();
  });

  it("stops the recording, opens the Meetings tab and hides itself", async () => {
    ipc.stopMeeting.mockResolvedValue({ ...RECORDING, stage: "writing" });
    const container = await open(true);
    fireEvent.click(screen.getByRole("button", { name: "12:34" }));
    expect(ipc.showInMainWindow).toHaveBeenCalledWith({ view: "meetings" });
    fireEvent.click(screen.getByRole("button", { name: /^Hide this pill/ }));
    expect(ipc.setMeetingPill).toHaveBeenCalledWith(false, true);
    expect(ipc.stopMeeting).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    // Its window goes a moment later, and mustn't say that PM records until then.
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
