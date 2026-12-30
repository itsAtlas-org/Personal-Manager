// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAccessRule, ChatArea, ChatAreaState } from "../lib/types";

const read = vi.fn<(id: number | null) => Promise<ChatAreaState[]>>();
const answer = vi.fn<(...a: unknown[]) => Promise<ChatAreaState[]>>();
vi.mock("../lib/ipc", () => ({
  chatAccess: (id: number | null) => read(id),
  answerChatAccess: (...a: unknown[]) => answer(...a),
}));

import { tellChatAccessChanged } from "../lib/chatAccess";
import { ChatAccessButton } from "./ChatAccessButton";

const state = (area: ChatArea, allowed: boolean, rule: ChatAccessRule = "ask"): ChatAreaState => ({
  area,
  allowed,
  rule,
  here: null,
});
const states = (calendar: boolean) => [
  state("calendar", calendar),
  state("work", false),
  state("people", false, "never"),
];

beforeEach(() => {
  read.mockReset().mockResolvedValue(states(false));
  answer.mockReset().mockResolvedValue(states(true));
});
afterEach(cleanup);

describe("the PM data button", () => {
  it("says how much this chat sees, and changes it for this chat", async () => {
    render(<ChatAccessButton conversationId={7} refreshKey="0" />);
    fireEvent.click(await screen.findByRole("button", { name: "PM data: none" }));
    fireEvent.click(screen.getByRole("switch", { name: "Calendar" }));
    expect(answer).toHaveBeenCalledWith(7, ["calendar"], true);
    await screen.findByRole("button", { name: "PM data: 1 of 3" });
  });

  it("can't switch on what is off for every chat", async () => {
    render(<ChatAccessButton conversationId={7} refreshKey="0" />);
    fireEvent.click(await screen.findByRole("button", { name: "PM data: none" }));
    expect(screen.getByRole("switch", { name: "Contacts" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Off for every chat, in Settings, under Assistant.")).toBeTruthy();
  });

  it("shows what holds before there is a chat, with nothing to change yet", async () => {
    render(<ChatAccessButton conversationId={null} refreshKey="0" />);
    fireEvent.click(await screen.findByRole("button", { name: "PM data: none" }));
    for (const one of screen.getAllByRole("switch")) {
      expect(one.hasAttribute("disabled")).toBe(true);
    }
  });

  it("reads again when the rule for every chat changes", async () => {
    render(<ChatAccessButton conversationId={7} refreshKey="0" />);
    await screen.findByRole("button", { name: "PM data: none" });
    read.mockResolvedValue(states(true));
    act(() => void tellChatAccessChanged());
    await waitFor(() => screen.getByRole("button", { name: "PM data: 1 of 3" }));
  });
});
