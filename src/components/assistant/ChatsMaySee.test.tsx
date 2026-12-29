// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatAccessRule, ChatAreaState } from "../../lib/types";

const read = vi.fn<() => Promise<ChatAreaState[]>>();
const setRule = vi.fn<(...a: unknown[]) => Promise<ChatAreaState[]>>();
vi.mock("../../lib/ipc", () => ({
  chatAccess: () => read(),
  setChatAccessRule: (...a: unknown[]) => setRule(...a),
}));

import { CHAT_ACCESS_EVENT } from "../../lib/chatAccess";
import { ChatsMaySee } from "./ChatsMaySee";

const calendar = (rule: ChatAccessRule): ChatAreaState[] => [
  { area: "calendar", rule, here: null, allowed: rule === "always" },
];
beforeEach(() => {
  read.mockReset().mockResolvedValue(calendar("ask"));
  setRule.mockReset();
});
afterEach(cleanup);

const option = async (name: string) =>
  within(await screen.findByRole("group", { name: "Calendar" })).getByRole("button", { name });

it("starts at Ask, and keeps a choice for every chat", async () => {
  setRule.mockResolvedValue(calendar("always"));
  const told = vi.fn();
  window.addEventListener(CHAT_ACCESS_EVENT, told);
  render(<ChatsMaySee />);
  expect((await option("Ask")).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(await option("Always"));
  expect(setRule).toHaveBeenCalledWith(["calendar"], "always");
  await waitFor(async () =>
    expect((await option("Always")).getAttribute("aria-pressed")).toBe("true"),
  );
  expect(told).toHaveBeenCalledOnce();
  window.removeEventListener(CHAT_ACCESS_EVENT, told);
});

it("stays where it was and says why when PM refuses", async () => {
  setRule.mockRejectedValue("The vault is locked.");
  render(<ChatsMaySee />);
  fireEvent.click(await option("Never"));
  await screen.findByText("The vault is locked.");
  expect((await option("Ask")).getAttribute("aria-pressed")).toBe("true");
});
