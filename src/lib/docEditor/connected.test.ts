// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A connected document in the editor: asked for where it lives, saved there, and never over a newer one.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  joined: false,
  lost: [],
  apart: false,
  ...over,
});
const kept = (over: object = {}): ConnectedWrite => ({
  status: "kept",
  document: row(),
  state: "waiting",
  why: null,
  message: null,
  ...over,
});
const lastSave = () => ipc.saveConnectedDocument.mock.lastCall!.slice(1, 4);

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
      waitingFor: "google_drive",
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
      expect.any(Number),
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
      expect.any(Number),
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
      expect.any(Number),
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

describe("an edit that isn't where the file lives yet", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is saved, goes again by itself, and brings what was changed there", async () => {
    const s = await open(word("m1", p(1, "One"), p(2, "Two")));
    s.subscribe(() => {});
    ipc.saveConnectedDocument.mockResolvedValue(kept());
    type(s, "A");
    await vi.advanceTimersByTimeAsync(5_000);
    await s.save();
    expect([s.dirty(), s.landed, s.notice?.kind]).toEqual([false, true, "saved"]);
    expect(s.notice?.text).toMatch(/on this computer.*as soon as it can/);

    const first = lastSave();
    ipc.saveConnectedDocument.mockResolvedValue(
      saved(word("m3", p(4, "AOne"), p(5, "Theirs")), { joined: true }),
    );
    await vi.advanceTimersByTimeAsync(45_000);
    expect(ipc.saveConnectedDocument).toHaveBeenCalledTimes(2);
    expect(lastSave()).toEqual([first[0], first[1], true]);
    // When it was typed, not when it was sent.
    expect(ipc.saveConnectedDocument.mock.lastCall![4]).toBe(50_000);
    expect(s.rich!.state.doc.textContent).toBe("AOneTheirs");
    expect([s.dirty(), s.notice?.text]).toEqual([
      false,
      "Saved, together with what was changed in Google Drive.",
    ]);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(ipc.saveConnectedDocument).toHaveBeenCalledTimes(2);
  });

  it("waits for the next save once something more is typed, which takes both", async () => {
    const s = await open(word("m1", p(1, "One")));
    s.subscribe(() => {});
    ipc.saveConnectedDocument.mockResolvedValue(kept());
    type(s, "A");
    await s.save();
    type(s, "B");
    await vi.advanceTimersByTimeAsync(100_000);
    expect(ipc.saveConnectedDocument).toHaveBeenCalledTimes(1);
    await s.save();
    expect(lastSave()).toEqual([
      "m1",
      { kind: "page", was: [p(1, "One")], now: [p(1, "BAOne")] },
      false,
    ]);
  });

  it("isn't mixed up with what is typed while another version comes back", async () => {
    const s = await open(word("m1", p(1, "One"), p(2, "Two")));
    let give!: (w: ConnectedWrite) => void;
    ipc.saveConnectedDocument.mockReturnValueOnce(new Promise((r) => (give = r)));
    type(s, "A");
    const saving = s.save();
    type(s, "B");
    give(saved(word("m3", p(4, "AOne"), p(5, "Theirs")), { joined: true }));
    await saving;
    expect(s.rich!.state.doc.textContent).toBe("BAOneTwo");
    expect(s.dirty()).toBe(true);
    ipc.saveConnectedDocument.mockResolvedValueOnce(
      saved(word("m4", p(7, "BAOne"), p(8, "Theirs")), { joined: true }),
    );
    await s.save();
    // Made on the version it was typed on. PM joins it with the newer one.
    expect(lastSave().slice(0, 2)).toEqual([
      "m1",
      { kind: "page", was: [p(1, "One"), p(2, "Two")], now: [p(1, "BAOne"), p(2, "Two")] },
    ]);
    expect(s.rich!.state.doc.textContent).toBe("BAOneTheirs");
    expect(s.dirty()).toBe(false);
  });

  it("lets a save wait for one that is on its way again", async () => {
    const s = await open(word("m1", p(1, "One")));
    s.subscribe(() => {});
    ipc.saveConnectedDocument.mockResolvedValueOnce(kept());
    type(s, "A");
    await s.save();
    let give!: (w: ConnectedWrite) => void;
    ipc.saveConnectedDocument.mockReturnValueOnce(new Promise((r) => (give = r)));
    await vi.advanceTimersByTimeAsync(45_000);
    type(s, "B");
    const saving = s.save();
    expect(s.saving).toBe("save");
    give(saved(word("m2", p(3, "AOne"))));
    ipc.saveConnectedDocument.mockResolvedValueOnce(saved(word("m3", p(3, "BAOne"))));
    await saving;
    expect(lastSave().slice(0, 2)).toEqual([
      "m2",
      { kind: "page", was: [p(3, "AOne")], now: [p(3, "BAOne")] },
    ]);
    expect([s.saving, s.dirty()]).toEqual([null, false]);
  });

  it("is left to the backend when the document is closed", async () => {
    const s = await open(word("m1", p(1, "One")));
    const stop = s.subscribe(() => {});
    ipc.saveConnectedDocument.mockResolvedValue(kept());
    type(s, "A");
    await s.save();
    stop();
    closeEditor();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(ipc.saveConnectedDocument).toHaveBeenCalledTimes(1);
  });

  it("says what the person has to do, and isn't sent again by itself then", async () => {
    const s = await open(word("m1", p(1, "One")));
    s.subscribe(() => {});
    ipc.saveConnectedDocument.mockResolvedValue(kept({ state: "asks" }));
    type(s, "A");
    await s.save();
    expect(s.notice).toMatchObject({ kind: "kept" });
    expect(s.notice?.text).toMatch(/you choose what stays/);
    expect(s.dirty()).toBe(false);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(ipc.saveConnectedDocument).toHaveBeenCalledTimes(1);
    ipc.saveConnectedDocument.mockResolvedValue(
      kept({ state: "stuck", why: "gone", message: "No such file." }),
    );
    type(s, "B");
    await s.save();
    expect(s.notice?.text).toMatch(/isn’t there any more\. No such file\.$/);
  });

  it("is in the page when the document is opened again, and the next save has all of it", async () => {
    const edited: EditBlock[] = [p(1, "AOne"), { t: "p", r: [{ x: "New" }] }];
    const s = await open({ ...word("m1", p(1, "One")), edited });
    expect(s.rich!.state.doc.textContent).toBe("AOneNew");
    expect(s.dirty()).toBe(false);
    ipc.saveConnectedDocument.mockResolvedValue(kept());
    type(s, "B");
    await s.save();
    expect(lastSave()[1]).toEqual({
      kind: "page",
      was: [p(1, "One")],
      now: [p(1, "BAOne"), { t: "p", r: [{ x: "New" }] }],
    });
  });

  it.each([
    [{ lost: ["there"] }, /yours is the later change/],
    [{ lost: ["here"] }, /that one stands\. Yours is under Earlier versions/],
    [{ lost: ["here", "there"] }, /Both are whole under Earlier versions/],
    [{ apart: true }, /a document of its own/],
  ])("says what became of it when both had changed the same: %j", async (over, words) => {
    const s = await open(word("m1", p(1, "One")));
    ipc.saveConnectedDocument.mockResolvedValue(
      saved(word("m2", p(1, "x")), { joined: true, ...over }),
    );
    type(s, "A");
    await s.save();
    expect(s.notice?.text).toMatch(words);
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
      expect.any(Number),
    );
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    expect(s.notice?.text).toMatch(/after the next sync/);
    expect(s.dirty()).toBe(false);
  });

  it("takes over what was changed there, unless something was typed since", async () => {
    const s = await open(text("m1", "One\n\nTwo"));
    ipc.saveConnectedDocument.mockResolvedValueOnce(
      saved(text("m2", "AOne\n\nTheirs"), { joined: true }),
    );
    type(s, "A");
    await s.save();
    expect(s.text()).toBe("AOne\n\nTheirs");
    expect(s.dirty()).toBe(false);
    let give!: (w: ConnectedWrite) => void;
    ipc.saveConnectedDocument.mockReturnValueOnce(new Promise((r) => (give = r)));
    type(s, "B");
    const saving = s.save();
    type(s, "C");
    give(saved(text("m3", "BAOne\n\nOther"), { joined: true }));
    await saving;
    expect([s.text(), s.dirty()]).toEqual(["CBAOne\n\nTheirs", true]);
    ipc.saveConnectedDocument.mockResolvedValueOnce(kept());
    await s.save();
    expect(lastSave()).toEqual(["m2", { kind: "text", text: "CBAOne\n\nTheirs" }, false]);
    expect(s.dirty()).toBe(false);
  });

  it("has no formatting when it isn't Markdown", async () => {
    const s = await open(text("m1", "* not a list", "text"));
    expect([s.rich, s.plain, s.onlyText]).toEqual([null, "* not a list", true]);
    s.showMarkdown(false);
    expect(s.rich).toBeNull();
  });
});
