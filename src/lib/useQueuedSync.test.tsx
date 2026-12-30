// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Drive, OneDrive and the folders in the one queue of Settings › Connectors: what a row says when its sync
// waits, has begun, or is behind a run PM began by itself.

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as ipc from "./ipc";
import { readSyncQueue, resetSyncQueue } from "./syncQueue";
import type { DriveSyncState, SyncEvent } from "./types";
import { useQueuedSync } from "./useQueuedSync";

vi.mock("./ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncDrive: vi.fn(),
}));

const IDLE: DriveSyncState = {
  running: false,
  processed: 0,
  total: null,
  started_at_ms: null,
  account: null,
  last_report: null,
  stopping: false,
  queued: [],
  queued_all: false,
};
let emit: (e: SyncEvent) => void;
let ends: Record<string, { ok: () => void; no: (why: string) => void }>;

beforeEach(() => {
  ends = {};
  vi.mocked(ipc.syncDrive).mockImplementation(
    (account) =>
      new Promise((resolve, reject) => {
        ends[String(account)] = { ok: () => resolve(0), no: reject };
      }),
  );
});
afterEach(resetSyncQueue);

const start = vi.fn(async () => undefined);
const mount = async () => {
  const { result } = renderHook(() =>
    useQueuedSync<DriveSyncState>("drive", (t) => `Google Drive (${t})`, ["a", "b"], {
      subscribe: async (cb) => {
        emit = cb;
        return () => {};
      },
      fetchStatus: async () => IDLE,
      targetOf: (s) => s.account,
      start,
      stop: async () => undefined,
      onSettled: () => {},
    }),
  );
  await act(async () => {});
  return result;
};

it("runs one account after the other and says which one waits", async () => {
  const ds = await mount();
  act(() => ds.current.sync("a"));
  act(() => ds.current.sync("b"));
  expect(ds.current.syncing).toBe(true);
  expect(ds.current.target).toBe("a");
  expect([...ds.current.queued]).toEqual(["b"]);
  expect(vi.mocked(ipc.syncDrive).mock.calls).toEqual([["a"]]);
  await act(async () => ends.a.ok());
  expect(ds.current.target).toBe("b");
  await act(async () => ends.b.ok());
  expect(ds.current.syncing).toBe(false);
  expect(start).not.toHaveBeenCalled();
});

it("says an account waits while PM is still at a run of its own", async () => {
  const ds = await mount();
  act(() => emit({ type: "counted", total: 9, target: null }));
  act(() => ds.current.sync("a"));
  expect(ds.current.target).toBeNull();
  expect([...ds.current.queued]).toEqual(["a"]);
  await act(async () => ends.a.ok());
});

it("shows what went wrong on the account's own block", async () => {
  const ds = await mount();
  act(() => ds.current.sync("a"));
  await act(async () => ends.a.no("Google said no."));
  await waitFor(() => expect(ds.current.error).toBe("Google said no."));
  expect(readSyncQueue().failed).toHaveLength(1);
});

it("leaves a sweep over everything to the backend", async () => {
  const ds = await mount();
  await act(async () => ds.current.sync(null));
  expect(start).toHaveBeenCalledWith(null);
  expect(ipc.syncDrive).not.toHaveBeenCalled();
});
