// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Documents tab's row menu, through the real right-click menu: Open uses the row's reader, Open
// project the reader provider's navigation, Copy title speaks, and Delete… opens the existing
// "Delete this file?" question and deletes nothing itself. The row stays focusable, which is the
// menu's keyboard route (the Menu key or Shift+F10 on it).

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "../lib/types";

const data = vi.hoisted(() => ({ docs: [] as unknown[] }));
const ipc = vi.hoisted(() => ({
  deleteDocument: vi.fn(async () => {}),
  ingestPaths: vi.fn(async () => []),
  sidecarStatus: vi.fn(async () => ({ state: "ready" }) as object),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    listDocuments: vi.fn(async () => data.docs),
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
const shown = vi.hoisted(() => ({
  editDocument: vi.fn(),
  newDocument: vi.fn(),
  useEditorShown: vi.fn(() => ({ state: "closed" })),
}));
vi.mock("../lib/docEditor/shown", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...shown,
}));
vi.mock("./OrphanSweepBanner", () => ({ OrphanSweepBanner: () => null }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
const webview = vi.hoisted(() => ({ drop: (() => {}) as (event: { payload: object }) => void }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (heard: typeof webview.drop) => {
      webview.drop = heard;
      return () => {};
    },
  }),
}));

import { DocumentsView } from "./DocumentsView";
import { ReaderProvider } from "../lib/reader";
import { CapabilityProvider } from "../lib/capabilities";
import { ThemeProvider } from "../theme";
import { ContextMenuHost } from "./ui/ContextMenuHost";
import { closeContextMenu } from "../lib/contextMenu";
import { announceWritten } from "../lib/documentWrites";
import { dismissLinkFailure } from "../lib/linkFailure";
import { LinkNotice } from "./LinkNotice";
import { TONE_MIX, tintedBadge, toneMix, toneSurface } from "../kit/ui/tone";

function doc(over: Partial<Document> = {}): Document {
  return {
    id: 1,
    title: "Pitch deck",
    source_path: null,
    ext: "md",
    byte_size: 10,
    chunk_count: 2,
    created_at: null,
    ingested_at: "2026-07-30T09:00:00Z",
    project: "Atlas",
    linked_projects: [],
    tags: [],
    importance: null,
    reviewed: true,
    last_activity: null,
    source_type: "vault",
    source_state: "ok",
    external_ref: null,
    source_id: null,
    ...over,
  } as unknown as Document;
}

const onOpenProject = vi.fn();
const writeText = vi.fn(async () => {});

async function view() {
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="documents" onOpenProject={onOpenProject}>
          <DocumentsView onReviewClick={() => {}} />
        </ReaderProvider>
      </CapabilityProvider>
      <ContextMenuHost />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const rightClick = (el: Element) => fireEvent.contextMenu(el, { clientX: 5, clientY: 5 });
const rowOf = (title: string) => screen.getByText(title).closest("tr")!;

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
  ipc.sidecarStatus.mockResolvedValue({ state: "ready" });
  localStorage.clear();
  data.docs = [doc(), doc({ id: 2, title: "Notes", project: "Beta" })];
  Object.assign(navigator, { clipboard: { writeText } });
});
afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
});

describe("a Documents row's menu", () => {
  it("opens for the row under the pointer, named for it, and from the keyboard on the focused row", async () => {
    await view();
    rightClick(rowOf("Notes"));
    expect(screen.getByRole("menu", { name: "Document Notes" })).toBeTruthy();
    act(() => closeContextMenu());

    const row = rowOf("Pitch deck");
    row.focus();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Document Pitch deck" })).toBeTruthy();
  });

  it("Open project goes to the row's project, and Copy title copies it", async () => {
    await view();
    rightClick(rowOf("Pitch deck"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open project Atlas" }));
    expect(onOpenProject).toHaveBeenCalledWith("Atlas");

    rightClick(rowOf("Pitch deck"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy title" }));
    expect(writeText).toHaveBeenCalledWith("Pitch deck");
  });

  it("Delete… opens the existing question and deletes nothing by itself", async () => {
    await view();
    rightClick(rowOf("Pitch deck"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Delete this file?")).toBeTruthy();
    expect(ipc.deleteDocument).not.toHaveBeenCalled();
  });

  it("files dropped while something is open over the tab aren't added behind it", async () => {
    await view();
    render(
      <ThemeProvider>
        <LinkNotice />
      </ThemeProvider>,
    );
    const drop = () =>
      act(async () => webview.drop({ payload: { type: "drop", paths: ["/tmp/a.txt"] } }));
    rightClick(rowOf("Pitch deck"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await screen.findByRole("dialog");
    await drop();
    expect(ipc.ingestPaths).not.toHaveBeenCalled();
    expect(screen.getByText(/^PM didn’t add what you dropped/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await drop();
    expect(ipc.ingestPaths).toHaveBeenCalledOnce();
    act(() => dismissLinkFailure());
  });

  it("Open in the editor does, on the row", async () => {
    await view();
    rightClick(rowOf("Notes"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in the editor" }));
    expect(shown.editDocument).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
  });

  it("keeps the row's own Delete button", async () => {
    await view();
    expect(
      within(rowOf("Pitch deck")).getByRole("button", { name: "Delete this document" }),
    ).toBeTruthy();
  });
});

describe("documents written in PM", () => {
  const newButton = () => screen.getByRole("button", { name: "New document" });

  it("New document starts in the project whose folder is open, or in none", async () => {
    await view();
    fireEvent.click(newButton());
    expect(shown.newDocument).toHaveBeenLastCalledWith("");
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    fireEvent.click(newButton());
    expect(shown.newDocument).toHaveBeenLastCalledWith("");
    fireEvent.click(screen.getByRole("button", { name: /^Beta/ }));
    fireEvent.click(newButton());
    expect(shown.newDocument).toHaveBeenLastCalledWith("Beta");
  });

  it("keeps the guide to a failed set-up from opening behind the editor", async () => {
    // The set-up fails with the editor open over the tab.
    let fail!: (status: object) => void;
    ipc.sidecarStatus.mockReturnValueOnce(new Promise((r) => (fail = r)));
    await view();
    shown.useEditorShown.mockReturnValue({ state: "open" });
    const failed = { state: "error", kind: "pip_failed", message: "No." };
    await act(async () => fail(failed));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The editor closes, and the status is read again.
    ipc.sidecarStatus.mockResolvedValue(failed);
    shown.useEditorShown.mockReturnValue({ state: "closed" });
    await act(async () => announceWritten(doc()));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("says that a set-up begun in the editor failed, though the editor was closed before it did", async () => {
    vi.useFakeTimers();
    try {
      ipc.sidecarStatus.mockResolvedValue({ state: "installing" });
      await view();
      expect(screen.queryByText(/needs setup to finish/)).toBeNull();
      ipc.sidecarStatus.mockResolvedValue({ state: "error", kind: "pip_failed", message: "No." });
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText(/needs setup to finish/)).toBeTruthy();
      const asked = ipc.sidecarStatus.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(ipc.sidecarStatus.mock.calls.length).toBe(asked);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a new one and a changed one as soon as the editor has saved it", async () => {
    await view();
    act(() => announceWritten(doc({ id: 9, title: "Essay", source_id: "doc:1" })));
    act(() => announceWritten(doc({ id: 2, title: "Notes, again" })));
    expect(rowOf("Essay")).toBeTruthy();
    expect(rowOf("Notes, again")).toBeTruthy();
    expect(screen.queryByText("Notes")).toBeNull();
  });
});

describe("what the tab tints red", () => {
  // The recipes' words clear 4.5:1 on their own tint (theme/contrast.test.ts); the bare token doesn't.
  const due = toneSurface("danger");

  it("takes the review banner, the source badge and the warning from the recipes", async () => {
    data.docs = [doc({ reviewed: false, source_type: "index_only", source_state: "unreachable" })];
    ipc.sidecarStatus.mockResolvedValue({ state: "error", kind: "packaging_bug", message: "No." });
    await view();

    const review = document.querySelector<HTMLElement>('[data-help="documents-review-banner"]')!;
    expect(review.style.color).toBe(due.color);
    expect(review.style.background).toBe(due.background);
    expect(review.style.borderColor).toBe(due.borderColor);

    const badge = screen.getByText("Source unreachable");
    expect(badge.style.color).toBe(tintedBadge("--st-due").color);
    expect(badge.style.background).toBe(tintedBadge("--st-due").background);
    expect(badge.style.borderColor).toBe(toneMix("--st-due", TONE_MIX.border));

    const warning = screen.getByText(/looks like a problem with PM itself/).closest("div[style]");
    expect((warning as HTMLElement).style.color).toBe(due.color);
    expect((warning as HTMLElement).style.background).toBe(due.background);
    // It was never announced, and still isn't.
    expect(warning!.getAttribute("role")).toBeNull();
    expect(warning!.className).toContain("mb-4");
  });
});
