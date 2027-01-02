// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A document can be left while it is being saved. The save goes on, a quit waits for it, and if it comes
// to nothing the text is still there and PM says so.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { Document, DocumentWrite } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  listDocumentDrafts: vi.fn(async () => ({ store: "here", drafts: [] })),
  // Nothing can be written down here, so everything that would lose the text asks (Drafts.test.tsx has
  // the other half).
  keepDocumentDraft: vi.fn(async () => Promise.reject(new Error("The vault is changing."))),
  documentEditText: vi.fn(),
  saveDocumentText: vi.fn(),
  joinDocumentText: vi.fn(async () => null),
  createDocument: vi.fn(),
  setUnsavedText: vi.fn(async () => {}),
  answerQuit: vi.fn<(goOn: boolean) => Promise<void>>(async () => {}),
  onQuitHeld: vi.fn<(heard: () => void) => Promise<() => void>>(async () => () => {}),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    getPref: vi.fn(async () => null),
    vaultStatus: vi.fn(async () => null),
    sidecarStatus: vi.fn(async () => ({ state: "ready" })),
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

import { CapabilityProvider } from "../../lib/capabilities";
import type { DocumentSession } from "../../lib/docEditor/session";
import {
  answerUnsavedAsk,
  dropAllText,
  editDocument,
  editorHoldsText,
  editorShown,
  leftSaving,
  newDocument,
  unsavedText,
} from "../../lib/docEditor/shown";
import { ReaderProvider } from "../../lib/reader";
import { ThemeProvider } from "../../theme";
import { DocumentEditorHost } from "./DocumentEditorHost";
import { LeftSaving } from "./LeftSaving";
import { UnsavedQuestion } from "./UnsavedQuestion";

const row = (id = 7, title = "Notes") =>
  ({
    id,
    title,
    project: "Kitchen",
    linked_projects: [],
    tags: [],
    source_type: "vault",
    source_id: null,
    ingested_at: "2026-07-30T09:00:00Z",
  }) as unknown as Document;
const saved = (doc = row()): DocumentWrite => ({
  status: "saved",
  document: doc,
  base_hash: "h2",
  changed: true,
  original_gone: false,
});
const STALE: DocumentWrite = {
  status: "refused",
  because: "stale",
  message: "This document has changed since you opened it.",
};

const session = (): DocumentSession => {
  const shown = editorShown();
  if (shown.state !== "open") throw new Error(`the editor is ${shown.state}`);
  return shown.session;
};
function type(words: string) {
  act(() => {
    const s = session();
    const { state } = s.rich!;
    s.setState(state.apply(state.tr.insertText(words, 1)));
  });
}
const button = (name: string | RegExp) => screen.getAllByRole("button", { name }).pop()!;
const open = (doc = row()) => act(async () => void (await editDocument(doc)));
const onScreen = () => screen.findByRole("textbox", { name: /, text$/ }, { timeout: 5000 });
const quit = () => act(async () => ipc.onQuitHeld.mock.lastCall![0]());

/** Open the document, type, press Save, and close it. Gives what answers the save. */
async function leave(doc = row(), typed = "Mine. ") {
  let give!: (w: DocumentWrite) => void;
  ipc.saveDocumentText.mockReturnValueOnce(new Promise((r) => (give = r)));
  await open(doc);
  await onScreen();
  type(typed);
  fireEvent.click(button("Save"));
  fireEvent.click(button(/^Close$/));
  return (w: DocumentWrite) => act(async () => give(w));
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
  ipc.documentEditText.mockImplementation(async (id: number) => ({
    id,
    title: id === 7 ? "Notes" : "Other",
    policy: { mode: "in_place", reason: "" },
    body: "Hello there",
    base_hash: "h1",
  }));
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="documents">
          <DocumentEditorHost view="documents" onView={() => {}} />
          <LeftSaving />
        </ReaderProvider>
      </CapabilityProvider>
      <UnsavedQuestion />
    </ThemeProvider>,
  );
  await act(async () => {});
});
afterEach(() => {
  act(() => {
    answerUnsavedAsk(false);
    dropAllText();
  });
  cleanup();
});

it("closes at once, says what it is saving, and nothing once it is saved", async () => {
  const give = await leave();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Saving “Notes”…")).toBeTruthy();
  expect(ipc.saveDocumentText).toHaveBeenCalledTimes(1);
  await give(saved());
  expect(screen.queryByText(/Notes/)).toBeNull();
  expect(leftSaving()).toEqual([]);
  expect(editorHoldsText()).toBe(false);
});

it("keeps the text of a save that failed, and opens it again as it was", async () => {
  const give = await leave();
  await give(STALE);
  expect(screen.getByText(/PM couldn’t finish saving “Notes”. This document has/)).toBeTruthy();
  expect(ipc.setUnsavedText.mock.lastCall).toEqual([true]);
  fireEvent.click(button("Open “Notes”"));
  expect((await onScreen()).textContent).toBe("Mine. Hello there");
  expect(button("Reload…")).toBeTruthy();
  expect(leftSaving()).toEqual([]);
  // It is an unsaved document like any other again.
  fireEvent.click(button(/^Close$/));
  expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
});

it("asks about what was typed after Save, and only about that", async () => {
  let give!: (w: DocumentWrite) => void;
  ipc.saveDocumentText.mockReturnValue(new Promise((r) => (give = r)));
  await open();
  await onScreen();
  type("Mine. ");
  fireEvent.click(button("Save"));
  type("Later. ");
  fireEvent.click(button(/^Close$/));
  const question = await screen.findByRole("dialog", { name: "Discard changes?" });
  expect(question.textContent).toMatch(/goes on saving “Notes”.*since you pressed Save/);
  fireEvent.click(within(question).getByRole("button", { name: "Discard" }));
  expect(editorShown().state).toBe("closed");
  await act(async () => give(saved()));
  expect(leftSaving()).toEqual([]);
});

it("stays open when the save fails before that question is answered", async () => {
  let give!: (w: DocumentWrite) => void;
  ipc.saveDocumentText.mockReturnValue(new Promise((r) => (give = r)));
  await open();
  await onScreen();
  type("Mine. ");
  fireEvent.click(button("Save"));
  type("Later. ");
  fireEvent.click(button(/^Close$/));
  await screen.findByRole("dialog", { name: "Discard changes?" });
  await act(async () => give(STALE));
  fireEvent.click(button("Discard"));
  expect(session().text()).toBe("Later. Mine. Hello there");
});

it("goes back to the same text when the document is opened while it is saved", async () => {
  const give = await leave();
  ipc.documentEditText.mockClear();
  await open();
  expect(ipc.documentEditText).not.toHaveBeenCalled();
  expect((await onScreen()).textContent).toBe("Mine. Hello there");
  expect(screen.queryByText("Saving “Notes”…")).toBeNull();
  await give(saved());
  expect(session().dirty()).toBe(false);
  expect(editorShown().state).toBe("open");
});

it("says it over another document, and asks about that one before going back", async () => {
  const give = await leave();
  await open(row(8, "Other"));
  await onScreen();
  type("Two. ");
  await give(STALE);
  const other = screen.getByRole("dialog", { name: "Other" });
  const back = () =>
    act(async () => {
      fireEvent.click(within(other).getByRole("button", { name: "Open “Notes”" }));
    });
  // Both would be lost with PM.
  expect(unsavedText()).toBe("Two. Hello there\n\nMine. Hello there");
  await back();
  fireEvent.click(button("Keep editing"));
  expect(session().title).toBe("Other");
  await back();
  fireEvent.click(button("Discard"));
  expect(session().title).toBe("Notes");
  expect((await onScreen()).textContent).toBe("Mine. Hello there");
});

it("makes a quit wait for the save, and asks when it fails", async () => {
  const give = await leave();
  await quit();
  expect(ipc.answerQuit.mock.calls).toEqual([[false]]);
  await give(saved());
  expect(ipc.answerQuit.mock.calls).toEqual([[false], [true]]);

  const fail = await leave(row(), "Again. ");
  await quit();
  await fail(STALE);
  expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
  expect(ipc.answerQuit.mock.calls).toEqual([[false], [true], [false]]);
});

it("does the same for a new document, which nothing else has yet", async () => {
  let give!: (w: DocumentWrite) => void;
  ipc.createDocument.mockReturnValue(new Promise((r) => (give = r)));
  await act(async () => void (await newDocument()));
  await onScreen();
  type("Fresh");
  fireEvent.click(button("Save"));
  fireEvent.click(button(/^Close$/));
  expect(screen.getByText("Saving “New document”…")).toBeTruthy();
  await act(async () => give({ ...STALE, because: "engine_not_ready", message: "No engine." }));
  expect(screen.getByText(/couldn’t finish saving “New document”. No engine./)).toBeTruthy();
  // Setting the engine up says "ready", which is not "saved".
  await act(async () => void (await leftSaving()[0].setUpEngine()));
  expect(leftSaving()).toHaveLength(1);
  fireEvent.click(button("Open “New document”"));
  expect((await onScreen()).textContent).toBe("Fresh");
});
