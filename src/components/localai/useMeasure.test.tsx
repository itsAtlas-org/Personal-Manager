// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The speed measurement as the tab holds it. It is the backend's job and takes minutes, so what is
// pinned here is that a view picks it up again, hears it end, and drops what was about another
// server.

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalMeasure } from "../../lib/types";

const activeLocalMeasure = vi.fn();
const measureLocalSpeed = vi.fn();
const cancelLocalMeasure = vi.fn();

vi.mock("../../lib/ipc", () => ({
  activeLocalMeasure: () => activeLocalMeasure(),
  measureLocalSpeed: (model: string) => measureLocalSpeed(model),
  cancelLocalMeasure: () => cancelLocalMeasure(),
}));

import { useMeasure } from "./useMeasure";

// Each test's job started at its own time, as every real one does.
let clock = 1000;
const job = (over: Partial<LocalMeasure> = {}): LocalMeasure => ({
  name: "gemma",
  running: true,
  phase: "waiting",
  run: 0,
  runs: 3,
  chat_may_reload: false,
  started_at_ms: clock,
  ending: null,
  detail: null,
  ...over,
});
const ended = (ending: LocalMeasure["ending"]) => job({ running: false, ending });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  clock += 1;
  activeLocalMeasure.mockResolvedValue(null);
  measureLocalSpeed.mockResolvedValue(undefined);
  cancelLocalMeasure.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function held(onLanded = vi.fn()) {
  const view = renderHook(({ epoch }) => useMeasure(epoch, onLanded), {
    initialProps: { epoch: 0 },
  });
  await tick();
  return { ...view, onLanded };
}

describe("useMeasure", () => {
  it("picks up a running measurement on mount, and reads it each second only while it runs", async () => {
    activeLocalMeasure.mockResolvedValue(job());
    const { result, onLanded } = await held();
    expect(result.current.job?.running).toBe(true);

    activeLocalMeasure.mockResolvedValue(job({ phase: "running", run: 2 }));
    await tick(1000);
    expect(result.current.job?.run).toBe(2);

    activeLocalMeasure.mockResolvedValue(ended("done"));
    await tick(1000);
    expect(result.current.job?.ending).toBe("done");
    expect(onLanded).toHaveBeenCalledTimes(1);

    const reads = activeLocalMeasure.mock.calls.length;
    await tick(10_000);
    expect(activeLocalMeasure.mock.calls.length).toBe(reads);
    expect(onLanded).toHaveBeenCalledTimes(1);
  });

  it("reads once, and no more, when nothing is running", async () => {
    await held();
    await tick(10_000);
    expect(activeLocalMeasure).toHaveBeenCalledTimes(1);
  });

  it("starts the model asked for, and is starting until the job can be seen", async () => {
    const { result } = await held();
    let accept = () => {};
    measureLocalSpeed.mockReturnValue(new Promise<void>((done) => (accept = done)));
    act(() => void result.current.start("gemma3:4b"));
    expect(measureLocalSpeed).toHaveBeenCalledWith("gemma3:4b");
    expect(result.current.starting).toBe(true);

    activeLocalMeasure.mockResolvedValue(job());
    await act(async () => accept());
    await tick();
    expect(result.current.starting).toBe(false);
    expect(result.current.job?.running).toBe(true);
  });

  it("says why a start was refused, in the backend's words", async () => {
    const { result } = await held();
    measureLocalSpeed.mockRejectedValue("This model can't answer chats, so it has no chat speed.");
    await act(() => result.current.start("nomic"));
    expect(result.current.error).toBe("This model can't answer chats, so it has no chat speed.");
    expect(result.current.starting).toBe(false);
    expect(result.current.job).toBeNull();

    // The next try starts clean.
    measureLocalSpeed.mockResolvedValue(undefined);
    await act(() => result.current.start("gemma"));
    expect(result.current.error).toBeNull();
  });

  it("drops how the last one ended, and a refusal, when the server changes", async () => {
    activeLocalMeasure.mockResolvedValue(ended("chat"));
    const { result, rerender } = await held();
    expect(result.current.job?.ending).toBe("chat");
    measureLocalSpeed.mockRejectedValue("no");
    await act(() => result.current.start("gemma"));
    expect(result.current.error).toBe("no");

    // Rust forgets a finished measurement when the server is saved.
    activeLocalMeasure.mockResolvedValue(null);
    rerender({ epoch: 1 });
    expect(result.current.job).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("keeps a running one through a server change, to hear that it stopped", async () => {
    activeLocalMeasure.mockResolvedValue(job());
    const { result, rerender } = await held();
    rerender({ epoch: 1 });
    expect(result.current.job?.running).toBe(true);
    activeLocalMeasure.mockResolvedValue(ended("server_changed"));
    await tick(1000);
    expect(result.current.job?.ending).toBe("server_changed");
  });

  it("shows an ending found on mount once, not on every visit after", async () => {
    activeLocalMeasure.mockResolvedValue(ended("cancelled"));
    const first = await held();
    expect(first.result.current.job?.ending).toBe("cancelled");
    first.unmount();

    const second = await held();
    expect(second.result.current.job).toBeNull();
    second.unmount();

    // A later measurement's is news again.
    activeLocalMeasure.mockResolvedValue({ ...ended("cancelled"), started_at_ms: clock + 500 });
    expect((await held()).result.current.job?.ending).toBe("cancelled");
  });

  it("cancels, and reads how that went without waiting for the next tick", async () => {
    activeLocalMeasure.mockResolvedValue(job());
    const { result } = await held();
    activeLocalMeasure.mockResolvedValue(ended("cancelled"));
    act(() => result.current.cancel());
    await tick();
    expect(cancelLocalMeasure).toHaveBeenCalledTimes(1);
    expect(result.current.job?.ending).toBe("cancelled");
  });
});
