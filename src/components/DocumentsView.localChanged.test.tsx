// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An open Documents list follows the local-folder watcher: a file renamed, deleted or moved out of a
// watched folder sends `local://changed`, and the list re-reads itself, once per burst (#1205),
// without the vault reap a full refresh runs. The end of a local-folder run re-reads the same way: a
// run can bring back a row the watcher had just marked missing, and nothing else says so.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, SyncEvent } from "../lib/types";

const data = vi.hoisted(() => ({
  docs: [] as unknown[],
  localChanged: [] as Array<() => void>,
  localSync: [] as Array<(event: SyncEvent) => void>,
}));
const ipc = vi.hoisted(() => ({
  listDocuments: vi.fn(async () => data.docs),
  reapDeletedVaultDocuments: vi.fn(async () => 0),
  onLocalChanged: vi.fn(async (handler: () => void) => {
    data.localChanged.push(handler);
    return () => {
      data.localChanged = data.localChanged.filter((h) => h !== handler);
    };
  }),
  onLocalSync: vi.fn(async (handler: (event: SyncEvent) => void) => {
    data.localSync.push(handler);
    return () => {
      data.localSync = data.localSync.filter((h) => h !== handler);
    };
  }),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    listDocumentDrafts: vi.fn(async () => ({ store: "here", drafts: [] })),
    duplicateSnapshot: vi.fn(async () => null),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
    vaultStatus: vi.fn(async () => null),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

import { DocumentsView } from "./DocumentsView";
import { announceLeft } from "../lib/documentWrites";
import { ReaderProvider } from "../lib/reader";
import { CapabilityProvider } from "../lib/capabilities";
import { ThemeProvider } from "../theme";

function doc(over: Partial<Document> = {}): Document {
  return {
    id: 1,
    title: "new-quote.txt",
    source_path: null,
    ext: null,
    byte_size: null,
    chunk_count: 1,
    created_at: null,
    ingested_at: "2026-12-09T09:00:00Z",
    project: "Unsorted",
    linked_projects: [],
    tags: [],
    importance: null,
    reviewed: true,
    last_activity: null,
    source_type: "index_only",
    source_state: "ok",
    external_ref: null,
    source_id: "local:k:f1",
    ...over,
  } as unknown as Document;
}

async function view() {
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="documents" onOpenProject={() => {}}>
          <DocumentsView />
        </ReaderProvider>
      </CapabilityProvider>
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  data.docs = [doc()];
  data.localChanged = [];
  data.localSync = [];
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("an open Documents list and the local-folder watcher", () => {
  it("re-reads once a burst of watcher changes settles, and shows a renamed file's new name", async () => {
    await view();
    expect(screen.getByText("new-quote.txt")).toBeTruthy();
    expect(data.localChanged).toHaveLength(1);
    const reads = ipc.listDocuments.mock.calls.length;
    // Opening the page still reaps deleted vault files, as before.
    const reaps = ipc.reapDeletedVaultDocuments.mock.calls.length;
    expect(reaps).toBe(1);

    vi.useFakeTimers();
    data.docs = [doc({ title: "renamed-quote.txt" })];
    // Three watcher batches in a row: one re-read, after the last of them has settled.
    act(() => {
      for (const changed of data.localChanged) changed();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    act(() => {
      for (const changed of data.localChanged) changed();
      for (const changed of data.localChanged) changed();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(ipc.listDocuments.mock.calls.length).toBe(reads);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(ipc.listDocuments.mock.calls.length).toBe(reads + 1);
    // A local-folder change never gives the vault reaper work (those documents are index-only), and
    // the reap holds the database lock and the ingest guard: the re-read leaves it out.
    expect(ipc.reapDeletedVaultDocuments.mock.calls.length).toBe(reaps);

    vi.useRealTimers();
    expect(await screen.findByText("renamed-quote.txt")).toBeTruthy();
    expect(screen.queryByText("new-quote.txt")).toBeNull();
  });

  it("re-reads when a local-folder run ends, so a row the run brought back stops saying missing", async () => {
    data.docs = [doc({ source_state: "source_missing" })];
    await view();
    expect(data.localSync).toHaveLength(1);
    const reads = ipc.listDocuments.mock.calls.length;
    const reaps = ipc.reapDeletedVaultDocuments.mock.calls.length;

    vi.useFakeTimers();
    data.docs = [doc({ title: "back-again.txt" })];
    // A pass starting and a file going through are not the end of a run: nothing is re-read for them.
    act(() => {
      for (const sync of data.localSync) {
        sync({ type: "counted", total: 1, target: null });
        sync({ type: "item", processed: 1, total: 1, name: "back-again.txt" });
      }
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(ipc.listDocuments.mock.calls.length).toBe(reads);

    act(() => {
      for (const sync of data.localSync) {
        sync({ type: "finished", report: {} } as unknown as SyncEvent);
      }
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(ipc.listDocuments.mock.calls.length).toBe(reads + 1);
    expect(ipc.reapDeletedVaultDocuments.mock.calls.length).toBe(reaps);

    vi.useRealTimers();
    expect(await screen.findByText("back-again.txt")).toBeTruthy();
  });

  it("re-reads when documents left with their account, as Settings lies over an open list", async () => {
    await view();
    const reaps = ipc.reapDeletedVaultDocuments.mock.calls.length;
    data.docs = [doc({ title: "still-here.txt" })];
    act(() => announceLeft());
    expect(await screen.findByText("still-here.txt")).toBeTruthy();
    expect(screen.queryByText("new-quote.txt")).toBeNull();
    expect(ipc.reapDeletedVaultDocuments.mock.calls.length).toBe(reaps);
  });

  it("stops listening when the view goes away", async () => {
    await view();
    expect(data.localChanged).toHaveLength(1);
    expect(data.localSync).toHaveLength(1);
    cleanup();
    await act(async () => {});
    expect(data.localChanged).toHaveLength(0);
    expect(data.localSync).toHaveLength(0);
  });
});
