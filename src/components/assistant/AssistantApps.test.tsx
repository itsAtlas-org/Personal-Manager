// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What other apps asked the assistant, and the mark on a suggestion of theirs. Everything here is invented.

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantAppTalk, AssistantEntry } from "../../lib/types";

const talk = vi.fn<() => Promise<AssistantAppTalk[]>>();
const clear = vi.fn<() => Promise<void>>();
const waiting = vi.fn<() => Promise<AssistantEntry[]>>();
let changed: (() => void)[] = [];
vi.mock("../../lib/ipc", () => ({
  assistantAppTalk: () => talk(),
  clearAssistantAppTalk: () => clear(),
  assistantWaiting: () => waiting(),
  onAssistantChanged: async (heard: () => void) => {
    changed.push(heard);
    return () => {};
  },
}));

import { useAppSuggested } from "../../lib/appSuggestions";
import { HELP } from "../../lib/help";
import { AssistantApps } from "./AssistantApps";
import { origin } from "./changeWords";

const asked = (n: number, over: Partial<AssistantAppTalk> = {}): AssistantAppTalk => ({
  app: "Desk",
  asked_at: `2026-12-30T10:0${n}:00.000Z`,
  question: `Question ${n}`,
  answer: `Answer ${n}`,
  model: "gemma",
  local: true,
  ...over,
});

beforeEach(() => {
  changed = [];
  talk.mockReset().mockResolvedValue([]);
  clear.mockReset().mockResolvedValue();
  waiting.mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

describe("AssistantApps", () => {
  it("takes no room until an app has asked something, and then shows it", async () => {
    const { container } = render(<AssistantApps />);
    await waitFor(() => expect(talk).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
    talk.mockResolvedValue([asked(1)]);
    await act(async () => changed.forEach((heard) => heard()));
    expect(screen.getByText("Question 1")).toBeTruthy();
    expect(screen.getByText("Answer 1")).toBeTruthy();
    expect(screen.getByText(/Desk/).textContent).toContain("gemma on your own server");
    const id = container.querySelector("[data-help]")!.getAttribute("data-help")!;
    expect(HELP[id]).toBeDefined();
  });

  it("shows the newest few, all on a press, and forgets them on another", async () => {
    talk.mockResolvedValue([5, 4, 3, 2, 1].map((n) => asked(n)));
    render(<AssistantApps />);
    await screen.findByText("Question 5");
    expect(screen.queryByText("Question 2")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    expect(screen.getByText("Question 1")).toBeTruthy();
    talk.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(screen.queryByText("Question 5")).toBeNull());
    expect(clear).toHaveBeenCalledOnce();
  });

  it("draws what another program wrote as plain text", async () => {
    const link = "[press](https://example.com) <b>me</b>";
    talk.mockResolvedValue([asked(1, { question: link, answer: link })]);
    const { container } = render(<AssistantApps />);
    await screen.findAllByText(link);
    expect(container.querySelector("a, b")).toBeNull();
  });
});

const from = (where: AssistantEntry["origin"]["from"], said: string) =>
  ({ origin: { from: where, conversation: null, message: null }, said }) as AssistantEntry;

describe("an app's suggestion", () => {
  it("says which app, in quotes its name can't close", () => {
    expect(origin(from("app", 'PM" says'))).toBe("Suggested by the app “PM' says”");
  });

  it("marks the tab while one waits, and not for the assistant's own", async () => {
    waiting.mockResolvedValue([from("report", "Daily plan")]);
    const { result } = renderHook(() => useAppSuggested());
    await waitFor(() => expect(waiting).toHaveBeenCalled());
    expect(result.current).toBe(false);
    waiting.mockResolvedValue([from("app", "Desk")]);
    await act(async () => changed.forEach((heard) => heard()));
    expect(result.current).toBe(true);
    waiting.mockResolvedValue([]);
    await act(async () => changed.forEach((heard) => heard()));
    expect(result.current).toBe(false);
  });
});
