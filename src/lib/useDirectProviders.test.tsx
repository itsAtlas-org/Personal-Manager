// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The read model behind the "Your own keys" cards and the chat chip. Where this computer is decides
// whether a free Gemini key may be used, and a time zone change emits nothing in PM, so coming back
// to the window reads the state again (#1201).

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const directProvidersState = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ directProvidersState: () => directProvidersState() }));

import { geminiView, stateWith } from "./directProvidersFixture";
import { useDirectProviders } from "./useDirectProviders";

const free = geminiView({ tier: "free" });
const before = stateWith([free], { chat: "gemini" });
const after = stateWith(
  [
    {
      ...free,
      blocked: {
        kind: "uk",
        label: "the United Kingdom",
        zone: "Europe/London",
        basis: "free",
      },
    },
  ],
  { chat: "gemini" },
);

const flush = () => act(async () => {});
const focus = async () => {
  act(() => void window.dispatchEvent(new Event("focus")));
  await flush();
};

beforeEach(() => directProvidersState.mockResolvedValue(before));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useDirectProviders", () => {
  it("reads again when the window comes back to the front", async () => {
    const { result, unmount } = renderHook(() => useDirectProviders());
    await flush();
    expect(result.current.state).toBe(before);

    directProvidersState.mockResolvedValue(after);
    await focus();
    expect(result.current.state).toBe(after);

    unmount();
    await focus();
    expect(directProvidersState).toHaveBeenCalledTimes(2);
  });

  it("reads nothing for a surface that asked for nothing", async () => {
    renderHook(() => useDirectProviders(false));
    await focus();
    expect(directProvidersState).not.toHaveBeenCalled();
  });
});
