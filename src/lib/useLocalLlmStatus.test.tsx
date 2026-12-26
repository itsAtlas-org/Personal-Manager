// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

// A rest lifts by the clock, not by an event, so the hook asks again when one is due to end. The
// rest of background work alone (#787) ends the same way.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { localLlmStatus } = vi.hoisted(() => ({ localLlmStatus: vi.fn() }));
const { listLocalLlmModels } = vi.hoisted(() => ({ listLocalLlmModels: vi.fn() }));
vi.mock("./ipc", () => ({
  listLocalLlmModels,
  localLlmStatus,
  onLocalLlmStatus: () => Promise.resolve(() => {}),
}));

import { inOllamaCloud, rememberServed } from "./ollamaCloud";
import { useLocalLlmStatus } from "./useLocalLlmStatus";

const resting = (over: object) => ({
  configured: true,
  in_cooldown: false,
  cooldown_remaining_s: 0,
  background_cooldown_remaining_s: 0,
  ...over,
});

describe("useLocalLlmStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localLlmStatus.mockReset();
    listLocalLlmModels.mockReset();
    listLocalLlmModels.mockResolvedValue([]);
    rememberServed([]);
  });
  afterEach(() => vi.useRealTimers());

  it("lists the models once the server answers, and not again on the slow tick", async () => {
    const server = { chat_local_model: "a", background_local_model: null };
    localLlmStatus.mockResolvedValue(resting({ ...server, reachable: false }));
    renderHook(() => useLocalLlmStatus(true));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(listLocalLlmModels).not.toHaveBeenCalled();
    localLlmStatus.mockResolvedValue(resting({ ...server, reachable: true }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(listLocalLlmModels).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(listLocalLlmModels).toHaveBeenCalledTimes(1);
  });

  it("drops the late answer of a server that has since gone", async () => {
    let answer: (served: object[]) => void = () => {};
    listLocalLlmModels.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const server = { chat_local_model: "a", background_local_model: null };
    localLlmStatus.mockResolvedValue(resting({ ...server, reachable: true }));
    renderHook(() => useLocalLlmStatus(true));
    await act(() => vi.advanceTimersByTimeAsync(0));
    localLlmStatus.mockResolvedValue(resting({ ...server, reachable: false }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await act(async () => answer([{ id: "old:latest", embedding: false, cloud: true }]));
    expect(inOllamaCloud("old:latest")).toBe(false);
  });

  it("asks again once a rest of background work alone is over", async () => {
    // Shorter than the hook's own slow poll, so only the rest's timer can ask in this window.
    localLlmStatus.mockResolvedValue(resting({ background_cooldown_remaining_s: 5 }));
    const { result } = renderHook(() => useLocalLlmStatus(true));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const atMount = localLlmStatus.mock.calls.length;
    localLlmStatus.mockResolvedValue(resting({}));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(localLlmStatus).toHaveBeenCalledTimes(atMount);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(localLlmStatus).toHaveBeenCalledTimes(atMount + 1);
    expect(result.current?.background_cooldown_remaining_s).toBe(0);
  });
});
