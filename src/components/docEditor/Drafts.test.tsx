// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is typed and not saved (#1137): it is written down by itself, comes back with its document, and is
// never asked about while it can be kept. And the editor as a page in the Documents tab.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Document, DocumentDraft, DocumentWrite } from "../../lib/types";

/** PM's own half, as far as the drafts go. */
const disk = vi.hoisted(() => ({
  drafts: new Map<string, DocumentDraft>(),
  docs: new Map<number, { title: string; body: string | null; hash: string }>(),
}));
const row = vi.hoisted(
  () =>
    (id: number, title = "Notes") =>
      ({
        id,
        title,
        project: "Kitchen",
        linked_projects: [],
        tags: [],
        source_type: "vault",
        source_id: null,
        ingested_at: "2026-07-30T09:00:00Z",
      }) as unknown as Document,
);
const ipc = vi.hoisted(() => ({
  listDocumentDrafts: vi.fn(async () => ({
    store: "here",
    drafts: [...disk.drafts.values()].map(({ id, document_id, title }) => ({
      id,
      document_id,
      title,
      typed_at: "2027-01-01T10:00:00Z",
    })),
  })),
  readDocumentDraft: vi.fn(async (id: string) => disk.drafts.get(id) ?? null),
  keepDocumentDraft: vi.fn(async (_store: string, draft: DocumentDraft) => {
    disk.drafts.set(draft.id, draft);
  }),
  forgetDocumentDraft: vi.fn(async (id: string) => void disk.drafts.delete(id)),
  documentEditText: vi.fn(async (id: number) => {
    const doc = disk.docs.get(id)!;
    return {
      id,
      title: doc.title,
      policy: { mode: doc.body == null ? "none" : "in_place", reason: "PM can't edit this one." },
      body: doc.body,
      base_hash: doc.hash,
    };
  }),
  getDocument: vi.fn(async (id: number) => row(id, disk.docs.get(id)!.title)),
  saveDocumentText: vi.fn<(id: number, base: string, text: string) => Promise<DocumentWrite>>(),
  sidecarStatus: vi.fn(async () => ({ state: "ready" })),
  setUnsavedText: vi.fn(async () => {}),
  answerQuit: vi.fn<(goOn: boolean) => Promise<void>>(async () => {}),
  onQuitHeld: vi.fn<(heard: () => void) => Promise<() => void>>(async () => () => {}),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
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
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

import { CapabilityProvider } from "../../lib/capabilities";
import { resetDrafts } from "../../lib/docEditor/drafts";
import type { DocumentSession } from "../../lib/docEditor/session";
import {
  closeEditor,
  dropAllText,
  editDocument,
  editorShown,
  noteRead,
  setEditorPlace,
} from "../../lib/docEditor/shown";
import { ReaderProvider } from "../../lib/reader";
import { ThemeProvider } from "../../theme";
import { DocumentEditorHost, DocumentEditorPage } from "./DocumentEditorHost";
import { LeftSaving } from "./LeftSaving";
import { UnsavedQuestion } from "./UnsavedQuestion";
import { UnsavedTexts } from "./UnsavedTexts";

type Tab = "focus" | "documents";
let goTo: (tab: Tab) => void;
function Tabs() {
  const [view, setView] = useState<Tab>("focus");
  goTo = setView;
  return (
    <ReaderProvider view={view}>
      <p>{`Tab: ${view}`}</p>
      {view === "documents" && (
        <DocumentEditorPage>
          <UnsavedTexts />
          <button type="button">Under it</button>
        </DocumentEditorPage>
      )}
      <DocumentEditorHost view={view} onView={setView} />
      <LeftSaving />
    </ReaderProvider>
  );
}

const session = (): DocumentSession => {
  const shown = editorShown();
  if (shown.state !== "open") throw new Error(`the editor is ${shown.state}`);
  return shown.session;
};
const type = (words: string) =>
  act(async () => {
    const s = session();
    const { state } = s.rich!;
    s.setState(state.apply(state.tr.insertText(words, 1)));
  });
const open = (id = 7) =>
  act(async () => void (await editDocument(row(id, disk.docs.get(id)!.title))));
const close = () => act(async () => void fireEvent.click(buttons("Close").pop()!));
const buttons = (name: string) => screen.getAllByRole("button", { name });
const kept = () => [...disk.drafts.values()].map((d) => d.body);
/** The editor is a chunk of its own. */
const text = () => screen.findByRole("textbox", { name: /, text$/ }, { timeout: 5000 });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function start() {
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <Tabs />
      </CapabilityProvider>
      <UnsavedQuestion />
    </ThemeProvider>,
  );
  return act(async () => {});
}

/** PM is ended and begun again: only what is on disk is left. */
async function again() {
  act(() => {
    dropAllText();
    resetDrafts();
  });
  cleanup();
  await start();
}

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.elementFromPoint ??= () => null;
});
beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  disk.drafts.clear();
  disk.docs = new Map([
    [7, { title: "Notes", body: "Hello there", hash: "h1" }],
    [8, { title: "Other", body: "Second", hash: "o1" }],
  ]);
  setEditorPlace("window");
  await start();
});
afterEach(() => {
  act(() => {
    dropAllText();
    noteRead();
    resetDrafts();
  });
  cleanup();
  vi.useRealTimers();
});

describe("what is typed and not saved", () => {
  it("is written down a moment after the last key, and once for all of it", async () => {
    await open();
    await text();
    vi.useFakeTimers();
    await type("a");
    await pass(300);
    await type("b");
    await pass(300);
    expect(ipc.keepDocumentDraft).not.toHaveBeenCalled();
    await pass(1000);
    expect(ipc.keepDocumentDraft).toHaveBeenCalledOnce();
    expect(ipc.keepDocumentDraft.mock.calls[0]).toEqual([
      "here",
      expect.objectContaining({ document_id: 7, body: "baHello there", mark: "h1", project: null }),
    ]);
    // Somebody who never stops typing isn't left without.
    for (let i = 0; i < 20; i++) {
      await type("c");
      await pass(500);
    }
    expect(ipc.keepDocumentDraft.mock.calls.length).toBeGreaterThan(1);
  });

  it("is kept when the document is closed, without a question, and is there again after PM was closed", async () => {
    await open();
    await text();
    await type("Mine. ");
    await close();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("“Notes” isn’t saved yet. PM keeps what you typed.")).toBeTruthy();
    expect(kept()).toEqual(["Mine. Hello there"]);

    await again();
    await open();
    expect((await text()).textContent).toBe("Mine. Hello there");
    expect(screen.getByText(/what you typed before and didn’t save/)).toBeTruthy();
    expect(session().dirty()).toBe(true);
  });

  it("goes once it is saved, and when it is typed back to what was saved", async () => {
    await open();
    await text();
    await type("Mine. ");
    await close();
    await open();
    await text();
    ipc.saveDocumentText.mockResolvedValue({
      status: "saved",
      document: row(7),
      base_hash: "h2",
      changed: true,
      original_gone: false,
    });
    await act(async () => void (await session().save()));
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(7, "h1", "Mine. Hello there");
    expect(kept()).toEqual([]);
  });

  it("is said to be on an older version, and is not saved over the newer one unasked", async () => {
    await open();
    await text();
    await type("Mine. ");
    await close();
    disk.docs.set(7, { title: "Notes", body: "Hello, all of you", hash: "h9" });
    await open();
    await text();
    expect(session().notice).toMatchObject({ kind: "refused", because: "stale" });
    expect(screen.getByRole("button", { name: "Reload…" })).toBeTruthy();
    expect(session().mark).toBe("h1");
  });

  it("is opened as a new document when PM can't edit the old one any more", async () => {
    await open();
    await text();
    await type("Mine. ");
    await close();
    disk.docs.set(7, { title: "Notes", body: null, hash: "h1" });
    await open();
    await act(
      async () =>
        void fireEvent.click(screen.getByRole("button", { name: "Open it as a new document" })),
    );
    expect((await text()).textContent).toBe("Mine. Hello there");
    expect([session().id, session().typedTitle]).toEqual([null, "Notes"]);
  });

  it("is only thrown away after a yes", async () => {
    await open();
    await text();
    await type("Mine. ");
    fireEvent.click(buttons("Discard…")[0]);
    const ask = () => screen.getByRole("dialog", { name: "Discard what you typed?" });
    fireEvent.click(within(ask()).getByRole("button", { name: "Keep it" }));
    expect(session().text()).toBe("Mine. Hello there");
    fireEvent.click(buttons("Discard…")[0]);
    await act(
      async () => void fireEvent.click(within(ask()).getByRole("button", { name: "Discard" })),
    );
    expect(editorShown().state).toBe("closed");
    expect(kept()).toEqual([]);
    expect(screen.queryByText(/isn’t saved yet/)).toBeNull();
  });

  it("is listed in Documents, to go on with or to throw away", async () => {
    await open();
    await text();
    await type("Mine. ");
    await close();
    act(() => goTo("documents"));
    await act(async () => {});
    const list = screen.getByRole("region", { name: "Not saved yet" });
    await act(
      async () => void fireEvent.click(within(list).getByRole("button", { name: "Open “Notes”" })),
    );
    expect((await text()).textContent).toBe("Mine. Hello there");
    await close();
    fireEvent.click(screen.getByRole("button", { name: "Discard what you typed in “Notes”" }));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Discard" })));
    expect(kept()).toEqual([]);
    expect(screen.queryByRole("region", { name: "Not saved yet" })).toBeNull();
  });

  it("lets PM quit at once, with all of it written down", async () => {
    await open();
    await text();
    await type("Mine. ");
    await act(async () => ipc.onQuitHeld.mock.lastCall![0]());
    expect(ipc.answerQuit.mock.calls).toEqual([[false], [true]]);
    expect(kept()).toEqual(["Mine. Hello there"]);
  });
});

describe("the editor as a page", () => {
  it("is in the Documents tab, survives another tab, and goes back where it was opened", async () => {
    await open();
    await text();
    expect(screen.getByRole("dialog", { name: "Notes" })).toBeTruthy();
    await type("Mine. ");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Full page" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Tab: documents")).toBeTruthy();
    expect((await text()).textContent).toBe("Mine. Hello there");
    // The list under it is there and out of reach.
    expect(screen.getByText("Under it").closest("[inert]")).toBeTruthy();

    await act(async () => goTo("focus"));
    expect(screen.queryByRole("textbox", { name: /, text$/ })).toBeNull();
    await act(async () => goTo("documents"));
    expect((await text()).textContent).toBe("Mine. Hello there");

    await close();
    expect(screen.getByText("Tab: documents")).toBeTruthy();
    expect(screen.getByText("Under it").closest("[inert]")).toBeNull();
  });

  it("is remembered, opens from any tab and goes back there", async () => {
    setEditorPlace("page");
    await open();
    await text();
    expect(screen.getByText("Tab: documents")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await close();
    expect(screen.getByText("Tab: focus")).toBeTruthy();
  });

  it("goes from one document to the next without a question", async () => {
    setEditorPlace("page");
    await open();
    await text();
    await type("Mine. ");
    await open(8);
    await act(async () => {});
    expect(session().title).toBe("Other");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(kept()).toEqual(["Mine. Hello there"]);
    await open(7);
    await act(async () => {});
    expect(session().text()).toBe("Mine. Hello there");
    act(closeEditor);
  });
});
