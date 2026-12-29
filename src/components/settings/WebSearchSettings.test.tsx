// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Search > Web search. What it says about where a message goes is the consent somebody reads
// before saving a key, so the sentences are pinned with the behaviour.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  webSearchState: vi.fn(),
  setWebSearchEnabled: vi.fn(),
  saveWebSearchKey: vi.fn(),
  clearWebSearchKey: vi.fn(),
  setWebSearchAuto: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import type { WebSearchState } from "../../lib/types";
import { WEB_SEARCH_EVENT } from "../../lib/webSearch";
import { WebSearchSettings } from "./WebSearchSettings";

const KEY = "BSA-example-key";
let state: WebSearchState;
const told = vi.fn();
const field = () => screen.getByLabelText("Brave Search API key") as HTMLInputElement;
const offer = () => screen.getByRole("switch", { name: "Offer Web beside the message box" });
const decides = () => screen.queryByRole("switch", { name: "Let PM decide when to search" });
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  vi.resetAllMocks();
  state = { enabled: true, key: "absent" };
  ipc.webSearchState.mockImplementation(async () => state);
  ipc.saveWebSearchKey.mockImplementation(async () => void (state = { ...state, key: "present" }));
  ipc.clearWebSearchKey.mockImplementation(async () => void (state = { ...state, key: "absent" }));
  ipc.setWebSearchEnabled.mockImplementation(
    async (enabled: boolean) => void (state = { ...state, enabled }),
  );
  ipc.setWebSearchAuto.mockImplementation(
    async (auto: boolean) => void (state = { ...state, auto }),
  );
  window.addEventListener(WEB_SEARCH_EVENT, told);
});
afterEach(() => {
  window.removeEventListener(WEB_SEARCH_EVENT, told);
  cleanup();
});
const open = async () => {
  render(<WebSearchSettings />);
  await act(async () => {});
};

describe("Settings > Search > Web search", () => {
  it("says, before there is a key, what goes to Brave and what it costs", async () => {
    await open();
    const words = document.body.textContent!.replace(/\s+/g, " ");
    expect(words).toContain(
      "what you type in that message then goes to Brave with your key, and nothing else does.",
    );
    expect(words).toContain(
      "If you let PM decide, search words taken from the last few messages you typed in a chat can go instead.",
    );
    expect(words).toContain("even when your chat runs on a model on this computer");
    expect(words).toContain("Brave charges per search. PM doesn't count these in its spending.");
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("says which language Brave searches in, since PM doesn't send one", async () => {
    await open();
    fireEvent.click(screen.getByText("About web search"));
    const words = document.body.textContent!.replace(/\s+/g, " ");
    expect(words).toContain("PM doesn't tell Brave which language you write in or where you are.");
    expect(words).toContain("Brave then gives results for English");
  });

  it("saves a key, empties the field, and tells the composer", async () => {
    await open();
    expect(field().type).toBe("password");
    fireEvent.change(field(), { target: { value: ` ${KEY} ` } });
    await press("Save key");
    expect(ipc.saveWebSearchKey.mock.calls).toEqual([[KEY]]);
    expect(field().value).toBe("");
    expect(screen.getByRole("status").textContent).toBe("✓ Saved to your keychain");
    expect(offer().getAttribute("aria-checked")).toBe("true");
    // Deciding for them is never where PM starts.
    expect(decides()!.getAttribute("aria-checked")).toBe("false");
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("keeps a key PM refused in the field, and says why", async () => {
    ipc.saveWebSearchKey.mockRejectedValue("That doesn't look like a key.");
    await open();
    fireEvent.change(field(), { target: { value: "two words" } });
    await press("Save key");
    expect(field().value).toBe("two words");
    expect(screen.getByText("That doesn't look like a key.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("removes the key, with somewhere for the focus to go", async () => {
    state = { enabled: true, key: "present" };
    await open();
    await press("Remove Brave Search key");
    expect(ipc.clearWebSearchKey).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole("button", { name: "Remove Brave Search key" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("switches the button off without touching the key", async () => {
    state = { enabled: true, key: "present" };
    await open();
    await act(async () => void fireEvent.click(offer()));
    expect(ipc.setWebSearchEnabled).toHaveBeenCalledWith(false);
    expect(ipc.clearWebSearchKey).not.toHaveBeenCalled();
    expect(offer().getAttribute("aria-checked")).toBe("false");
    // With the button gone there is nothing for PM to decide.
    expect(decides()).toBeNull();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("lets PM decide only when told to, and tells the composer", async () => {
    state = { enabled: true, key: "present" };
    await open();
    await act(async () => void fireEvent.click(decides()!));
    expect(ipc.setWebSearchAuto.mock.calls).toEqual([[true]]);
    expect(decides()!.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain(
      "What you typed in the chat can then go to Brave without you pressing Web.",
    );
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("offers to remove a key it can't read", async () => {
    state = { enabled: true, key: "unreadable" };
    await open();
    expect(screen.getByText(/can't read your saved Brave key/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Brave Search key" })).toBeTruthy();
  });
});
