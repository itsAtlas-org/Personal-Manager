// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A connected document in the editor: asked for where it lives, saved there, and never over a newer one.

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConnectedOpened, ConnectedWrite, Document, DocumentEditPolicy } from "../types";

const ipc = vi.hoisted(() => ({
  allowConnectedEditing: vi.fn(),
  answerQuit: vi.fn(),
  createDocument: vi.fn(),
  documentEditPolicy: vi.fn(),
  documentEditText: vi.fn(),
  ensureSidecar: vi.fn(),
  getDocument: vi.fn(),
  openConnectedDocument: vi.fn(),
  saveConnectedDocument: vi.fn(),
  saveDocumentText: vi.fn(),
  setDocumentMetadata: vi.fn(),
  sidecarStatus: vi.fn(),
}));
vi.mock("../ipc", () => ipc);

import type { EditBlock } from "./connectedTypes";
import type { DocumentSession } from "./session";
import { allowEditing, closeEditor, dropAllText, editDocument, editorShown } from "./shown";

const row = (over: Partial<Document> = {}) =>
  ({
    id: 7,
    title: "Beds.docx",
    project: "Garden",
    source_type: "index_only",
    linked_projects: [],
    ...over,
  }) as Document;
const policy = (over: object = {}): DocumentEditPolicy => ({
  mode: "in_place",
  reason: "Saving changes the file in Google Drive.",
  elsewhere: { kind: "word", home: "google_drive", allowed: true, ...over },
});
const word = (mark: string, ...blocks: EditBlock[]): ConnectedOpened => ({
  kind: "word",
  mark,
  body: null,
  page: { blocks, pictures: [] },
});
const text = (mark: string, body: string, kind: "markdown" | "text" = "markdown") => ({
  kind,
  mark,
  body,
  page: null,
});
const p = (k: number, x: string): EditBlock => ({ t: "p", k, r: [{ x }] });
const saved = (opened: ConnectedOpened, over: object = {}): ConnectedWrite => ({
  status: "saved",
  document: row(),
  opened,
  changed: true,
  came_back_different: false,
  indexed: true,
  ...over,
});

async function open(opened: ConnectedOpened): Promise<DocumentSession> {
  ipc.documentEditPolicy.mockResolvedValue(policy({ kind: opened.kind }));
  ipc.openConnectedDocument.mockResolvedValue({
    status: "open",
    title: "Beds.docx",
    policy: policy(),
    ...opened,
  });
  await editDocument(row());
  const shown = editorShown();
  if (shown.state !== "open") throw new Error(JSON.stringify(shown));
  return shown.session;
}

function type(session: DocumentSession, words: string) {
  const { state } = session.rich!;
  session.setState(state.apply(state.tr.insertText(words, 1)));
}

beforeEach(() => {
  vi.clearAllMocks();
  dropAllText();
});

describe("the first Edit in an account", () => {
  beforeEach(() => ipc.documentEditPolicy.mockResolvedValue(policy({ allowed: false })));

  it("asks the person before it asks Google, and opens nothing on a no", async () => {
    await editDocument(row());
    expect(editorShown()).toMatchObject({ state: "asking", home: "google_drive" });
    expect(ipc.allowConnectedEditing).not.toHaveBeenCalled();
    closeEditor();
    expect(ipc.openConnectedDocument).not.toHaveBeenCalled();
  });

  it("opens the document after the yes", async () => {
    ipc.allowConnectedEditing.mockResolvedValue(policy());
    ipc.openConnectedDocument.mockResolvedValue({
      status: "open",
      title: "Beds.docx",
      policy: policy(),
      ...word("m1", p(1, "One")),
    });
    await editDocument(row());
    const done = allowEditing();
    expect(editorShown()).toMatchObject({
      state: "opening",
      waiting: expect.stringContaining("Google"),
    });
    await done;
    expect(ipc.allowConnectedEditing).toHaveBeenCalledExactlyOnceWith(7);
    expect(editorShown().state).toBe("open");
  });

  it("says why when Google didn't", async () => {
    ipc.allowConnectedEditing.mockRejectedValue("PM wasn't allowed to change your files.");
    await editDocument(row());
    await allowEditing();
    expect(editorShown()).toMatchObject({
      state: "failed",
      message: "PM wasn't allowed to change your files.",
    });
  });
});

describe("a Word file", () => {
  it("sends what was opened and what it is now, each save on the last one", async () => {
    const s = await open(word("m1", p(1, "One"), p(2, "Two")));
    ipc.saveConnectedDocument.mockResolvedValueOnce(saved(word("m2", p(5, "Oh One"), p(6, "Two"))));
    type(s, "Oh ");
    await s.save();
    const was = [p(1, "One"), p(2, "Two")];
    const now = [p(1, "Oh One"), p(2, "Two")];
    expect(ipc.saveConnectedDocument).toHaveBeenLastCalledWith(
      7,
      "m1",
      { kind: "page", was, now },
      false,
    );
    expect(s.dirty()).toBe(false);
    expect(s.notice).toEqual({ kind: "saved", text: "Saved" });

    ipc.saveConnectedDocument.mockResolvedValueOnce(saved(word("m3", p(5, "x"))));
    type(s, "Ah ");
    await s.save();
    expect(ipc.saveConnectedDocument).toHaveBeenLastCalledWith(
      7,
      "m2",
      { kind: "page", was: [p(5, "Oh One"), p(6, "Two")], now: [p(5, "Ah Oh One"), p(6, "Two")] },
      false,
    );
    // What came back is what is shown.
    expect(s.rich!.state.doc.textContent).toBe("x");
    expect(s.dirty()).toBe(false);
  });

  it("keeps what is typed while a save is on its way, unsaved", async () => {
    const s = await open(word("m1", p(1, "One")));
    let give!: (w: ConnectedWrite) => void;
    ipc.saveConnectedDocument.mockReturnValue(new Promise((r) => (give = r)));
    type(s, "A");
    const saving = s.save();
    type(s, "B");
    give(saved(word("m2", p(3, "AOne"))));
    await saving;
    expect(s.rich!.state.doc.textContent).toBe("BAOne");
    expect(s.dirty()).toBe(true);
    ipc.saveConnectedDocument.mockResolvedValue(saved(word("m3", p(3, "BAOne"))));
    await s.save();
    expect(ipc.saveConnectedDocument).toHaveBeenLastCalledWith(
      7,
      "m2",
      { kind: "page", was: [p(3, "AOne")], now: [p(3, "BAOne")] },
      false,
    );
  });

  it("isn't written over a newer one, and Reload takes that", async () => {
    const s = await open(word("m1", p(1, "One")));
    ipc.saveConnectedDocument.mockResolvedValue({
      status: "refused",
      because: "stale",
      message: "This file has changed.",
    });
    type(s, "My ");
    await s.save();
    expect(s.notice).toMatchObject({ kind: "refused", because: "stale" });
    expect(s.rich!.state.doc.textContent).toBe("My One");
    ipc.openConnectedDocument.mockResolvedValue({
      status: "open",
      title: "Beds.docx",
      policy: policy(),
      ...word("m9", p(1, "Theirs")),
    });
    await s.reload();
    expect(s.rich!.state.doc.textContent).toBe("Theirs");
    expect(s.dirty()).toBe(false);
  });

  it("is only saved with a different look when the person says so", async () => {
    const s = await open(word("m1", p(1, "One")));
    ipc.saveConnectedDocument.mockResolvedValueOnce({
      status: "refused",
      because: "looks_different",
      message: "Word can't show some of this.",
    });
    type(s, "A");
    await s.save();
    ipc.saveConnectedDocument.mockResolvedValueOnce(
      saved(word("m2", p(1, "AOne")), { came_back_different: true }),
    );
    await s.save(true);
    expect(ipc.saveConnectedDocument.mock.calls.map((c) => c[3])).toEqual([false, true]);
    expect(s.notice?.text).toMatch(/^Saved\. Word shows/);
  });

  it("asks for the permission again when it was taken away, and saves then", async () => {
    const s = await open(word("m1", p(1, "One")));
    ipc.saveConnectedDocument.mockResolvedValueOnce({
      status: "refused",
      because: "needs_permission",
      message: "Google has to let PM change your files first.",
    });
    type(s, "A");
    await s.save();
    ipc.allowConnectedEditing.mockResolvedValue(policy());
    ipc.saveConnectedDocument.mockResolvedValueOnce(saved(word("m2", p(1, "AOne"))));
    await s.allowAndSave();
    expect(s.notice).toEqual({ kind: "saved", text: "Saved" });
    expect(s.dirty()).toBe(false);
  });

  it("becomes PM's own Markdown document with Save as", async () => {
    const s = await open(word("m1", { t: "p", k: 1, s: "title", r: [{ x: "One" }] }));
    ipc.createDocument.mockResolvedValue({
      status: "saved",
      document: row({ id: 8, title: "Copy", source_type: "vault" }),
      base_hash: "h1",
      changed: true,
      original_gone: false,
    });
    expect(await s.create("Copy", "")).toBeNull();
    expect(ipc.createDocument).toHaveBeenCalledWith("Copy", "", "One", 7);
    expect([s.elsewhere, s.namedElsewhere, s.dirty()]).toEqual([false, false, false]);
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "" });
    type(s, "A");
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(8, "h1", "AOne");
    expect(ipc.saveConnectedDocument).not.toHaveBeenCalled();
  });

  it("isn't opened when the page wouldn't say what the file says", async () => {
    // A character no page can hold.
    const odd: EditBlock = { t: "p", k: 1, r: [{ x: "a\u0001b" }] };
    await expect(open(word("m1", odd))).rejects.toThrow("can't show this document");
  });
});

describe("a text file", () => {
  it("is Markdown here and saved where it lives, under its own name", async () => {
    const s = await open(text("m1", "# One"));
    expect(s.rich!.state.doc.child(0).type.name).toBe("heading");
    expect(s.namedElsewhere).toBe(true);
    ipc.saveConnectedDocument.mockResolvedValue(saved(text("m2", "# AOne"), { indexed: false }));
    type(s, "A");
    await s.save();
    expect(ipc.saveConnectedDocument).toHaveBeenCalledWith(
      7,
      "m1",
      { kind: "text", text: "# AOne" },
      false,
    );
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    expect(s.notice?.text).toMatch(/after the next sync/);
    expect(s.dirty()).toBe(false);
  });

  it("has no formatting when it isn't Markdown", async () => {
    const s = await open(text("m1", "* not a list", "text"));
    expect([s.rich, s.plain, s.onlyText]).toEqual([null, "* not a list", true]);
    s.showMarkdown(false);
    expect(s.rich).toBeNull();
  });
});
