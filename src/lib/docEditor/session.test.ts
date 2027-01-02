// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document being edited (#1135): nothing typed is lost or called saved that isn't, whatever a write
// comes to.

import { Selection } from "prosemirror-state";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Document, DocumentEdit, DocumentWrite } from "../types";

const ipc = vi.hoisted(() => ({
  saveDocumentText: vi.fn(),
  createDocument: vi.fn(),
  documentEditText: vi.fn(),
  getDocument: vi.fn(),
  setDocumentMetadata: vi.fn(),
  sidecarStatus: vi.fn(),
  ensureSidecar: vi.fn(),
  joinDocumentText: vi.fn(),
  followOriginal: vi.fn(),
  onDocumentEdit: vi.fn(),
  documentEditPolicy: vi.fn(),
  lookBeforeTurning: vi.fn(),
  turnIntoDocument: vi.fn(),
  leaveAsFile: vi.fn(),
  openConnectedDocument: vi.fn(),
  saveConnectedDocument: vi.fn(),
  allowConnectedEditing: vi.fn(),
}));
vi.mock("../ipc", () => ipc);

import { onDocumentWritten, withWritten } from "../documentWrites";
import { MAX_TEXT_BYTES, RICH_TEXT_BYTES } from "./open";
import { docSchema as S } from "./schema";
import { DocumentSession, type ElsewhereFile } from "./session";
import {
  answerUnsavedAsk,
  beforeLosingText,
  closeEditor,
  dropAllText,
  editDocument,
  editorShown,
  newDocument,
  allowEditing,
  stayFile,
  turnDocument,
  turnNow,
} from "./shown";

const row = (over: Partial<Document> = {}) =>
  ({ id: 7, title: "Notes", project: "Kitchen", linked_projects: [], ...over }) as Document;
const edit = (over: Partial<DocumentEdit> = {}): DocumentEdit => ({
  id: 7,
  title: "Notes",
  policy: { mode: "in_place", reason: "" },
  body: "Hello\n\n* one",
  base_hash: "h1",
  ...over,
});
const saved = (over: Partial<Document> = {}, hash = "h2"): DocumentWrite => ({
  status: "saved",
  document: row(over),
  base_hash: hash,
  changed: true,
  original_gone: false,
});

function type(session: DocumentSession, words: string) {
  const { state } = session.rich!;
  session.setState(state.apply(state.tr.insertText(words, 1)));
}

/** A promise held open until it is told. */
function held<T>() {
  let give!: (v: T) => void;
  const promise = new Promise<T>((r) => (give = r));
  return { promise, give };
}

beforeEach(() => {
  vi.clearAllMocks();
  ipc.sidecarStatus.mockResolvedValue({ state: "ready" });
  dropAllText();
});

/** A page with a comment the person took the end off, which hides the rest of the document. */
function broken(id = 7): DocumentSession {
  const s = DocumentSession.of(edit({ id, body: "<!-- note -->\n\nAfter" }), "");
  const { state } = s.rich!;
  s.setState(state.apply(state.tr.delete(11, 14)));
  return s;
}

describe("saving", () => {
  it("sends the whole text with the hash it was read under, and the next save the new one", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = DocumentSession.of(edit(), "Kitchen");
    expect(s.dirty()).toBe(false);
    type(s, "Oh. ");
    expect(s.dirty()).toBe(true);
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h1", "Oh. Hello\n\n* one");
    expect(s.dirty()).toBe(false);
    expect(s.notice).toEqual({ kind: "saved", text: "Saved" });
    type(s, "Again. ");
    expect(s.notice).toBeNull();
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h2", "Again. Oh. Hello\n\n* one");
  });

  it("can't be pressed twice, and what is typed meanwhile stays unsaved", async () => {
    const write = held<DocumentWrite>();
    ipc.saveDocumentText.mockReturnValue(write.promise);
    const s = DocumentSession.of(edit(), "");
    type(s, "A");
    const first = s.save();
    void s.save();
    expect(s.saving).toBe("save");
    type(s, "B");
    write.give(saved());
    await first;
    expect(ipc.saveDocumentText).toHaveBeenCalledTimes(1);
    expect(s.saving).toBeNull();
    expect(s.dirty()).toBe(true);
    expect(s.text()).toBe("BAHello\n\n* one");
  });

  it("isn't fooled by the Markdown switch pressed during a save", async () => {
    const write = held<DocumentWrite>();
    ipc.saveDocumentText.mockReturnValue(write.promise);
    const s = DocumentSession.of(edit(), "");
    type(s, "A");
    const first = s.save();
    s.showMarkdown(true);
    s.setPlain(`${s.plain}!`);
    write.give(saved());
    await first;
    expect(s.dirty()).toBe(true);
    s.setPlain(s.plain.slice(0, -1));
    expect(s.dirty()).toBe(false);
  });

  it("says so when Markdown can't say what the page shows, and saves it only when asked again", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = broken();
    await s.save();
    await s.save();
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    expect(s.notice?.kind).toBe("misread");
    expect(s.notice?.text).toContain("“<!-- note”");
    expect(s.dirty()).toBe(true);
    await s.save(true);
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(7, "h1", "<!-- note \n\nAfter");
    expect(s.notice).toEqual({ kind: "saved", text: "Saved" });
    expect(s.dirty()).toBe(false);
  });

  it("stops saying it once the page changes or the Markdown is looked at, and saves that", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = broken();
    await s.save();
    const { state } = s.rich!;
    s.setState(state.apply(state.tr.insertText("-->", 11)));
    expect(s.notice).toBeNull();
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h1", "<!-- note -->\n\nAfter");
    const other = broken();
    await other.save();
    other.showMarkdown(true);
    expect(other.notice).toBeNull();
    await other.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h1", "<!-- note \n\nAfter");
  });

  it("doesn't say it of what is saved", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    // Saved from the Markdown, the page then shows what the file says.
    const s = broken();
    await s.save();
    s.showMarkdown(true);
    await s.save();
    s.showMarkdown(false);
    expect(s.rich!.state.doc.childCount).toBe(1);
    expect(s.dirty()).toBe(false);
    await s.save();
    expect(s.notice).toEqual({ kind: "saved", text: "Saved" });
    // A look without a save still finds the page as it was.
    const other = broken();
    other.showMarkdown(true);
    other.showMarkdown(false);
    expect(other.rich!.state.doc.childCount).toBe(2);
    await other.save(true);
    await other.save();
    expect(other.notice).toEqual({ kind: "saved", text: "Saved" });
  });

  it("says it is saving before it stops to write what takes long", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = DocumentSession.of(edit({ body: "" }), "");
    type(s, "*a* ".repeat(2001));
    const done = s.save();
    expect(s.saving).toBe("save");
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    await done;
    expect(ipc.saveDocumentText).toHaveBeenCalledTimes(1);
    expect(s.saving).toBeNull();
    expect(s.dirty()).toBe(false);
  });

  it("says it in Save as too, and there the next press saves", async () => {
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine" }));
    const s = broken();
    expect(await s.create("Mine", "")).toMatchObject({
      kind: "misread",
      text: expect.stringMatching(/Press Save again to save it anyway\.$/),
    });
    expect(s.saving).toBeNull();
    expect(ipc.createDocument).not.toHaveBeenCalled();
    expect(await s.create("Mine", "")).toBeNull();
    expect(ipc.createDocument).toHaveBeenCalledWith("Mine", "", "<!-- note \n\nAfter", 7);
  });

  it.each(["stale", "gone", "rebuilding", "another_writer", "engine_not_ready"] as const)(
    "refused as %s keeps the text and shows the sentence",
    async (because) => {
      ipc.saveDocumentText.mockResolvedValue({ status: "refused", because, message: "No." });
      const s = DocumentSession.of(edit(), "");
      type(s, "Mine. ");
      await s.save();
      expect(s.notice).toEqual({ kind: "refused", because, text: "No." });
      expect(s.text()).toBe("Mine. Hello\n\n* one");
      expect(s.dirty()).toBe(true);
      // Typing on doesn't take the reason away.
      type(s, "x");
      expect(s.notice?.text).toBe("No.");
    },
  );

  it("says what a failure says, and keeps the text", async () => {
    ipc.saveDocumentText.mockRejectedValue("The disk is full.");
    const s = DocumentSession.of(edit(), "");
    type(s, "Mine. ");
    await s.save();
    expect(s.notice).toEqual({ kind: "failed", text: "The disk is full." });
    expect(s.dirty()).toBe(true);
  });

  it("isn't there for a document that can only be copied", async () => {
    const s = DocumentSession.of(edit({ policy: { mode: "copy_only", reason: "A PDF." } }), "");
    expect(s.canSave).toBe(false);
    await s.save();
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
  });
});

describe("Save as", () => {
  it("goes on with the copy, says the original is unchanged, and announces both ids", async () => {
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine", project: "Unsorted" }));
    const heard = vi.fn();
    const off = onDocumentWritten(heard);
    const s = DocumentSession.of(edit(), "Kitchen");
    type(s, "Mine. ");
    expect(await s.create("Mine", "")).toBeNull();
    off();
    expect(ipc.createDocument).toHaveBeenCalledWith("Mine", "", "Mine. Hello\n\n* one", 7);
    expect(s.id).toBe(9);
    expect(s.project).toBe("");
    expect(s.canSave).toBe(true);
    expect(s.dirty()).toBe(false);
    expect(s.notice).toEqual({
      kind: "saved",
      text: "Saved as “Mine”. The original is unchanged.",
      original: { id: 7, title: "Notes" },
    });
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }), 7);
  });

  it("refused, changes nothing and gives the sentence back", async () => {
    const no = { status: "refused", because: "title_too_long", message: "Too long." };
    ipc.createDocument.mockResolvedValue(no);
    const s = DocumentSession.of(edit(), "");
    type(s, "Mine. ");
    expect(await s.create("x", "")).toMatchObject({ text: "Too long." });
    expect(s.id).toBe(7);
    expect(s.dirty()).toBe(true);
  });

  it("never calls an original unchanged that has been deleted, as the write says it was", async () => {
    ipc.createDocument.mockResolvedValue({
      ...saved({ id: 9, title: "Mine" }),
      original_gone: true,
    });
    const s = DocumentSession.of(edit(), "");
    type(s, "x");
    await s.create("Mine", "");
    expect(s.notice).toEqual({
      kind: "saved",
      text: "Saved as “Mine”. The original has been deleted.",
    });
  });
});

describe("the document engine", () => {
  const open = async () => {
    ipc.documentEditText.mockResolvedValue(edit());
    await editDocument(row());
    const shown = editorShown();
    if (shown.state !== "open") throw new Error(shown.state);
    await Promise.resolve();
    return shown.session;
  };

  it("is asked after as the editor opens, and set up with the text kept", async () => {
    ipc.sidecarStatus.mockResolvedValue({ state: "not_installed" });
    const setUp = held<void>();
    ipc.ensureSidecar.mockReturnValue(setUp.promise);
    const s = await open();
    expect(s.engine).toEqual({ state: "missing", failed: undefined });
    type(s, "Mine. ");
    const done = s.setUpEngine();
    void s.setUpEngine();
    expect(s.engine).toEqual({ state: "working" });
    type(s, "More. ");
    setUp.give();
    await done;
    expect(ipc.ensureSidecar).toHaveBeenCalledOnce();
    expect(s.engine).toEqual({ state: "ready" });
    expect(s.notice?.text).toBe("The document engine is ready. You can save now.");
    expect(s.text()).toBe("More. Mine. Hello\n\n* one");
    expect(s.dirty()).toBe(true);
  });

  it("says why it couldn't be set up, and can be tried again", async () => {
    ipc.sidecarStatus.mockResolvedValue({ state: "not_installed" });
    ipc.ensureSidecar.mockRejectedValueOnce("No internet.").mockResolvedValueOnce(undefined);
    const s = await open();
    await s.setUpEngine();
    expect(s.engine).toEqual({ state: "missing", failed: "No internet." });
    await s.setUpEngine();
    expect(s.engine).toEqual({ state: "ready" });
  });

  it("is known to be missing from a save it refused, and waited for where it is on its way", async () => {
    ipc.saveDocumentText.mockResolvedValue({
      status: "refused",
      because: "engine_not_ready",
      message: "Not set up.",
    });
    const s = await open();
    expect(s.engine).toEqual({ state: "ready" });
    type(s, "x");
    await s.save();
    expect(s.engine).toEqual({ state: "missing" });
    closeEditor();
    ipc.sidecarStatus.mockResolvedValue({ state: "installing" });
    ipc.ensureSidecar.mockReturnValue(new Promise(() => {}));
    expect((await open()).engine).toEqual({ state: "working" });
  });

  it("is there once a save has worked, whoever set it up", async () => {
    ipc.sidecarStatus.mockResolvedValue({ state: "error", message: "No.", kind: "pip_failed" });
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = await open();
    expect(s.engine).toEqual({ state: "missing", failed: "No." });
    type(s, "x");
    await s.save();
    expect(s.engine).toEqual({ state: "ready" });
  });

  it("set up while a save worked anyway, says neither that it is ready nor that it failed", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    for (const failed of [false, true]) {
      const setUp = held<void>();
      ipc.ensureSidecar.mockReturnValue(
        setUp.promise.then(() => (failed ? Promise.reject(new Error("No.")) : undefined)),
      );
      const s = DocumentSession.of(edit(), "");
      const done = s.setUpEngine();
      type(s, "x");
      await s.save();
      setUp.give();
      await done;
      expect(s.engine).toEqual({ state: "ready" });
      expect(s.notice?.text).toBe("Saved");
    }
  });

  it("keeps why it couldn't be set up when a save is refused for it", async () => {
    ipc.sidecarStatus.mockResolvedValue({ state: "error", message: "No.", kind: "pip_failed" });
    ipc.saveDocumentText.mockResolvedValue({
      status: "refused",
      because: "engine_not_ready",
      message: "Not set up.",
    });
    const s = await open();
    const before = s.engine;
    type(s, "x");
    await s.save();
    expect(s.engine).toEqual(before);
    expect(s.engine).not.toBe(before);
  });

  it("ready again takes no other reason away", async () => {
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "No." });
    ipc.ensureSidecar.mockResolvedValue(undefined);
    const s = DocumentSession.of(edit(), "");
    type(s, "x");
    await s.save();
    await s.setUpEngine();
    expect(s.notice?.text).toBe("No.");
    // Saved, but search still has the old text.
    ipc.saveDocumentText.mockRejectedValue("Search has the old text.");
    await s.save();
    await s.setUpEngine();
    expect(s.notice?.text).toBe("Search has the old text.");
    const b = broken();
    await b.save();
    await b.setUpEngine();
    expect(b.notice?.kind).toBe("misread");
  });
});

describe("Reload", () => {
  it("takes the document as it is now", async () => {
    ipc.documentEditText.mockResolvedValue(edit({ body: "Newer", base_hash: "h9" }));
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = DocumentSession.of(edit(), "");
    type(s, "Mine. ");
    await s.reload();
    expect(s.text()).toBe("Newer");
    expect(s.dirty()).toBe(false);
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(7, "h9", "Newer");
  });

  it("that fails keeps what was typed", async () => {
    ipc.documentEditText.mockRejectedValue("It's gone.");
    const s = DocumentSession.of(edit(), "");
    type(s, "Mine. ");
    await s.reload();
    expect(s.text()).toBe("Mine. Hello\n\n* one");
    expect(s.notice).toEqual({ kind: "failed", text: "It's gone." });
  });
});

describe("Reload, with more typed while it is on its way", () => {
  it("keeps what was typed", async () => {
    const now = held<DocumentEdit>();
    ipc.documentEditText.mockReturnValue(now.promise);
    const s = DocumentSession.of(edit(), "");
    const done = s.reload();
    type(s, "Mine. ");
    now.give(edit({ body: "Newer", base_hash: "h9" }));
    await done;
    expect(s.text()).toBe("Mine. Hello\n\n* one");
    expect(s.dirty()).toBe(true);
    expect(s.reloading).toBe(false);
  });
});

describe("the Markdown switch", () => {
  it.each([
    ["1. a\n1. b", "1. a\n2. b"],
    ["a\n\n\nb", "a\n\nb"],
    ["- a\n    - b", "- a\n  - b"],
    ["| A |\n|---|\n| 1 |", "| A   |\n| --- |\n| 1   |"],
  ])("%j made %j is not saved yet, though the page looks the same", async (body, now) => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    const s = DocumentSession.of(edit({ body }), "");
    s.showMarkdown(true);
    s.setPlain(now);
    s.showMarkdown(false);
    expect(s.dirty()).toBe(true);
    // Typing something and taking it back doesn't make it so either.
    const { state } = s.rich!;
    const at = Selection.atStart(state.doc).from;
    s.setState(state.apply(state.tr.insertText("x", at)));
    s.setState(s.rich!.state.apply(s.rich!.state.tr.delete(at, at + 1)));
    expect(s.rich!.state.doc.eq(state.doc)).toBe(true);
    expect(s.dirty()).toBe(true);
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h1", now);
    expect(s.dirty()).toBe(false);
    s.showMarkdown(true);
    s.showMarkdown(false);
    expect(s.dirty()).toBe(false);
  });

  it("shows the same document's text, and a look finds the page as it was", () => {
    const s = DocumentSession.of(edit(), "");
    type(s, "x");
    const { state } = s.rich!;
    s.showMarkdown(true);
    expect(s.plain).toBe("xHello\n\n* one");
    s.showMarkdown(false);
    expect(s.rich!.state).toBe(state);
  });

  it("carries an edit back to the page, and still knows what was saved", () => {
    const s = DocumentSession.of(edit(), "");
    s.showMarkdown(true);
    s.setPlain("Hello\n\n* one\n* two");
    s.showMarkdown(false);
    expect(s.rich!.state.doc.textContent).toBe("Helloonetwo");
    expect(s.dirty()).toBe(true);
    s.showMarkdown(true);
    s.setPlain("Hello\n\n* one");
    s.showMarkdown(false);
    expect(s.dirty()).toBe(false);
  });
});

describe("size", () => {
  it("opens a long document as Markdown, and says so", () => {
    const long = "word ".repeat(RICH_TEXT_BYTES / 5 + 10).trimEnd();
    const s = DocumentSession.of(edit({ body: long }), "");
    expect(s.rich).toBeNull();
    expect(s.plainOnly).toMatch(/long document/);
    expect(s.longText).toBe(true);
    expect(s.tooLong).toBe(false);
  });

  it("opens a document with a very long table as Markdown, and says why", () => {
    const s = DocumentSession.of(edit({ body: `| A |\n|---|${"\n| 1 |".repeat(1200)}` }), "");
    expect(s.rich).toBeNull();
    expect(s.plainOnly).toMatch(/table rows/);
    expect(s.longText).toBe(true);
  });

  it("says it is too long while it is typed, not at the save", async () => {
    const s = DocumentSession.of(edit({ body: "x".repeat(MAX_TEXT_BYTES) }), "");
    expect(s.tooLong).toBe(false);
    s.setPlain(`${s.plain}é`);
    expect(s.tooLong).toBe(true);
    await s.save();
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    s.setPlain(s.plain.slice(0, -1));
    expect(s.tooLong).toBe(false);
  });
});

describe("opening", () => {
  it("shows the document, or why it can't be edited", async () => {
    ipc.documentEditText.mockResolvedValueOnce(edit());
    await editDocument(row());
    const shown = editorShown();
    expect(shown.state === "open" && shown.session.project).toBe("Kitchen");
    closeEditor();
    ipc.documentEditText.mockResolvedValueOnce(
      edit({ body: null, policy: { mode: "none", reason: "A chat." } }),
    );
    await editDocument(row());
    expect(editorShown()).toEqual({ state: "failed", title: "Notes", message: "A chat." });
  });

  it("replaces a document with text in it that can't be written down only after asking", async () => {
    await newDocument("Unsorted");
    const shown = editorShown();
    if (shown.state !== "open") throw new Error("the editor is closed");
    expect(shown.session.project).toBe("");
    type(shown.session, "x");
    await editDocument(row());
    await settled();
    expect(editorShown()).toBe(shown);
    expect(ipc.documentEditText).not.toHaveBeenCalled();
    answerUnsavedAsk(false);
  });

  it("goes ahead unless something would be lost", async () => {
    const go = vi.fn();
    beforeLosingText("restart", go);
    await newDocument();
    beforeLosingText("restart", go);
    expect(go).toHaveBeenCalledTimes(2);
    const shown = editorShown();
    if (shown.state === "open") type(shown.session, "x");
    beforeLosingText("restart", go);
    await settled();
    expect(go).toHaveBeenCalledTimes(2);
    answerUnsavedAsk(false);
    expect(go).toHaveBeenCalledTimes(2);
    beforeLosingText("restart", go);
    await settled();
    answerUnsavedAsk(true);
    expect(go).toHaveBeenCalledTimes(3);
  });
});

describe("the title and the project", () => {
  const filed = (over: Partial<Document> = {}) =>
    row({ tags: ["a"], importance: "high", linked_projects: ["Attic", "Garden"], ...over });

  it("go with a save of the text, the title in the same write", async () => {
    ipc.saveDocumentText.mockResolvedValue({ ...saved(), document: filed({ title: "Plans" }) });
    ipc.setDocumentMetadata.mockResolvedValue(filed({ title: "Plans", project: "Attic" }));
    const heard: string[] = [];
    const stop = onDocumentWritten((d) => heard.push(`${d.title} in ${d.project}`));
    const s = DocumentSession.of(edit(), "Kitchen", row());
    s.setTitle(" Plans ");
    s.setProject("Attic");
    type(s, "A");
    await s.save();
    stop();
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(7, "h1", "AHello\n\n* one", "Plans");
    // Its tags, its importance and its other projects stay, and none is named twice.
    expect(ipc.setDocumentMetadata).toHaveBeenCalledWith(7, "Attic", ["Garden"], ["a"], "high");
    expect(heard).toEqual(["Plans in Kitchen", "Plans in Attic"]);
    expect([s.title, s.typedTitle, s.project, s.dirty()]).toEqual([
      "Plans",
      "Plans",
      "Attic",
      false,
    ]);
    expect(s.notice).toEqual({ kind: "saved", text: "Saved" });
  });

  it("say so when only the filing failed, and keep the name to try again", async () => {
    ipc.getDocument.mockResolvedValue(filed());
    ipc.setDocumentMetadata.mockRejectedValue("No room.");
    const s = DocumentSession.of(edit(), "Kitchen", row());
    s.setProject("Attic");
    await s.save();
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    expect(s.notice?.kind).toBe("failed");
    expect(s.notice?.text).toContain("“Attic” (No room.)");
    expect([s.project, s.dirty()]).toEqual(["Attic", true]);
  });

  it("aren't filed anywhere when the text was refused", async () => {
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "No." });
    const s = DocumentSession.of(edit(), "Kitchen", row());
    s.setProject("Attic");
    type(s, "A");
    await s.save();
    expect(ipc.setDocumentMetadata).not.toHaveBeenCalled();
    expect(s.dirty()).toBe(true);
  });

  it("take Unsorted, in any capitals, for an empty box", async () => {
    ipc.getDocument.mockResolvedValue(filed());
    ipc.setDocumentMetadata.mockResolvedValue(filed({ project: "Unsorted" }));
    const s = DocumentSession.of(edit(), "", row());
    s.setProject("unsorted");
    expect(s.dirty()).toBe(false);
    const t = DocumentSession.of(edit(), "Kitchen", row());
    t.setProject("");
    expect(t.dirty()).toBe(true);
    await t.save();
    expect(ipc.setDocumentMetadata.mock.calls[0].slice(0, 2)).toEqual([7, "Unsorted"]);
    expect([t.project, t.dirty()]).toEqual(["", false]);
  });

  it("typed on during a save stay unsaved", async () => {
    const write = held<DocumentWrite>();
    ipc.saveDocumentText.mockReturnValue(write.promise);
    const s = DocumentSession.of(edit(), "Kitchen", row());
    s.setTitle("Plans");
    const first = s.save();
    s.setTitle("Plans for May");
    write.give(saved({ title: "Plans" }));
    await first;
    expect([s.title, s.typedTitle, s.dirty()]).toEqual(["Plans", "Plans for May", true]);
  });

  it("make a new document without asking again, and an emptied title changes nothing", async () => {
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Hello", project: "Garden" }));
    const s = DocumentSession.blank("Garden");
    type(s, "Hello");
    await s.save();
    expect(ipc.createDocument).toHaveBeenCalledWith("", "Garden", "Hello", null);
    expect([s.id, s.typedTitle, s.project, s.dirty()]).toEqual([9, "Hello", "Garden", false]);
    s.setTitle("  ");
    expect(s.dirty()).toBe(false);
  });

  it("go with the text when a reload drops it", async () => {
    ipc.documentEditText.mockResolvedValue(edit({ title: "Newer" }));
    const s = DocumentSession.of(edit(), "Kitchen", row());
    s.setTitle("Plans");
    s.setProject("Attic");
    await s.reload();
    expect([s.typedTitle, s.project, s.dirty()]).toEqual(["Newer", "Kitchen", false]);
  });
});

/** What couldn't be written down was tried by now. */
const settled = () => new Promise((r) => setTimeout(r));

describe("a file that lives elsewhere", () => {
  const page = (words: string) =>
    S.nodes.doc.create(null, S.nodes.paragraph.create({ align: "justify" }, S.text(words)));
  const file = (over: Partial<ElsewhereFile> = {}): ElsewhereFile => ({
    row: row(),
    policy: { mode: "in_place", reason: "" },
    page: page("There"),
    save: vi.fn(async () => ({ status: "saved" as const, document: row() })),
    read: vi.fn(async () => page("New")),
    mark: "m1",
    toDraft: (now) => now.textContent,
    fromDraft: (written) => page(written),
    ...over,
  });

  it("hands its writer the page itself, and only a changed one", async () => {
    const f = file();
    const s = DocumentSession.elsewhere(f);
    expect(s.dirty()).toBe(false);
    await s.save();
    expect(f.save).not.toHaveBeenCalled();
    type(s, "Hi ");
    expect(s.dirty()).toBe(true);
    await s.save();
    expect(f.save).toHaveBeenCalledExactlyOnceWith(s.rich!.state.doc, false, expect.any(Number));
    expect(s.dirty()).toBe(false);
    expect(s.notice?.text).toBe("Saved");
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    // For "Copy my text".
    expect(s.text()).toContain("Hi There");
  });

  it("has no Markdown to switch to, and needs no document engine", async () => {
    ipc.sidecarStatus.mockClear();
    ipc.sidecarStatus.mockResolvedValue({ state: "missing" });
    const session = DocumentSession.elsewhere(file());
    await session.checkEngine();
    session.showMarkdown(true);
    expect(session.rich).not.toBeNull();
    expect(session.engine.state).toBe("ready");
    expect(ipc.sidecarStatus).not.toHaveBeenCalled();
  });

  it("keeps the text when the file has changed or can't be reached, and takes it again on Reload", async () => {
    const save = vi
      .fn<ElsewhereFile["save"]>()
      .mockResolvedValueOnce({ status: "refused", because: "stale", message: "It has changed." })
      .mockRejectedValueOnce("No connection.");
    const s = DocumentSession.elsewhere(file({ save }));
    type(s, "Hi ");
    await s.save();
    expect(s.notice).toEqual({ kind: "refused", because: "stale", text: "It has changed." });
    await s.save();
    expect(s.notice).toEqual({ kind: "failed", text: "No connection." });
    expect(s.dirty()).toBe(true);
    await s.reload();
    expect(s.rich!.state.doc.textContent).toBe("New");
    expect(s.dirty()).toBe(false);
    expect(s.reloading).toBe(false);
  });

  it("is moved to another project without a write to the file", async () => {
    ipc.setDocumentMetadata.mockResolvedValue(row({ project: "Garden" }));
    const f = file({ row: row({ tags: [], importance: null }) });
    const s = DocumentSession.elsewhere(f);
    s.setProject("Garden");
    await s.save();
    expect(ipc.setDocumentMetadata).toHaveBeenCalledWith(7, "Garden", [], [], null);
    expect(f.save).not.toHaveBeenCalled();
    expect(s.dirty()).toBe(false);
  });
});

describe("the lists that show documents", () => {
  it("put a new one first and a changed one in its place", () => {
    const list = [row({ id: 1 }), row({ id: 2 })];
    expect(withWritten(list, row({ id: 3 })).map((d) => d.id)).toEqual([3, 1, 2]);
    expect(withWritten(list, row({ id: 2, title: "New" }))[1].title).toBe("New");
  });
});

describe("a document with an original in Google Drive", () => {
  const came = (text: string, saved = text) => ({ text, saved, base_hash: "h9" });

  it("takes over what changed there, beside what is being typed", async () => {
    const s = DocumentSession.of(edit({ body: "One\n\nTwo" }), "");
    type(s, "Oh. ");
    ipc.joinDocumentText.mockResolvedValue(came("Oh. One\n\nTwo there", "One\n\nTwo there"));
    expect(await s.catchUp()).toBe(true);
    expect(ipc.joinDocumentText).toHaveBeenCalledWith(7, "One\n\nTwo", "Oh. One\n\nTwo");
    expect(s.text()).toBe("Oh. One\n\nTwo there");
    expect(s.dirty()).toBe(true);
    ipc.saveDocumentText.mockResolvedValue(saved());
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h9", "Oh. One\n\nTwo there");
  });

  it("has nothing to save when nothing was typed", async () => {
    const s = DocumentSession.of(edit(), "");
    ipc.joinDocumentText.mockResolvedValue(came("Hello there\n\n* one"));
    await s.catchUp();
    expect(s.text()).toBe("Hello there\n\n* one");
    expect(s.dirty()).toBe(false);
  });

  it("does the same in the Markdown", async () => {
    const s = DocumentSession.of(edit(), "");
    s.showMarkdown(true);
    ipc.joinDocumentText.mockResolvedValue(came("Hello there\n\n* one"));
    await s.catchUp();
    expect([s.plain, s.rich, s.dirty()]).toEqual(["Hello there\n\n* one", null, false]);
    s.showMarkdown(false);
    expect(s.text()).toBe("Hello there\n\n* one");
  });

  it("asks again when somebody typed while it was asked", async () => {
    const s = DocumentSession.of(edit({ body: "One" }), "");
    const first = held<unknown>();
    ipc.joinDocumentText.mockReturnValueOnce(first.promise);
    ipc.joinDocumentText.mockResolvedValueOnce(came("Oh. One there", "One there"));
    const done = s.catchUp();
    type(s, "Oh. ");
    first.give(came("One there"));
    await done;
    expect(s.text()).toBe("Oh. One there");
  });

  it("leaves the page alone when PM has the same text already", async () => {
    const s = DocumentSession.of(edit(), "");
    const page = s.rich!.state;
    ipc.joinDocumentText.mockResolvedValue({ ...came("Hello\n\n* one"), base_hash: "h1" });
    expect(await s.catchUp()).toBe(false);
    expect(s.rich!.state).toBe(page);
  });

  it("saves on top of it when the save was made on the text before", async () => {
    const s = DocumentSession.of(edit({ body: "One\n\nTwo" }), "");
    type(s, "Oh. ");
    ipc.saveDocumentText.mockResolvedValueOnce({
      status: "refused",
      because: "stale",
      message: "No",
    });
    ipc.saveDocumentText.mockResolvedValueOnce(saved());
    ipc.joinDocumentText.mockResolvedValue(came("Oh. One\n\nTwo there", "One\n\nTwo there"));
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenLastCalledWith(7, "h9", "Oh. One\n\nTwo there");
    expect([s.landed, s.notice?.kind]).toEqual([true, "saved"]);
  });

  it("still says it when another document was changed under the editor", async () => {
    const s = DocumentSession.of(edit(), "");
    type(s, "Oh. ");
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "No" });
    ipc.joinDocumentText.mockResolvedValue(null);
    await s.save();
    expect(ipc.saveDocumentText).toHaveBeenCalledTimes(1);
    expect(s.notice).toEqual({ kind: "refused", because: "stale", text: "No" });
  });

  it("takes over after a save what came during it", async () => {
    const s = DocumentSession.of(edit(), "");
    type(s, "Oh. ");
    const save = held<DocumentWrite>();
    ipc.saveDocumentText.mockReturnValue(save.promise);
    const done = s.save();
    expect(await s.catchUp()).toBe(false);
    expect(ipc.joinDocumentText).not.toHaveBeenCalled();
    ipc.joinDocumentText.mockResolvedValue(came("Oh. Hello you\n\n* one"));
    save.give(saved());
    await done;
    await vi.waitFor(() => expect(s.text()).toBe("Oh. Hello you\n\n* one"));
  });
});

describe("turning a file into a document", () => {
  const file = row({ source_type: "index_only", source_id: "gdrive:a@example.org:F1" });
  const own = row({ source_type: "vault", source_id: "gdrive:a@example.org:F1" });
  const policy = (over = {}) => ({
    mode: "in_place",
    reason: "",
    elsewhere: { kind: "google_doc", home: "google_drive", allowed: true, turns: false, ...over },
  });
  const page = { blocks: [{ t: "p", k: 1, r: [{ x: "Hello" }] }], pictures: [] };
  beforeEach(() => {
    ipc.documentEditPolicy.mockResolvedValue(policy());
    ipc.lookBeforeTurning.mockResolvedValue({ status: "looked", home: "google_drive", holds: {} });
    ipc.turnIntoDocument.mockResolvedValue({ status: "done", document: own });
    ipc.documentEditText.mockResolvedValue(edit());
    ipc.followOriginal.mockResolvedValue(undefined);
    ipc.leaveAsFile.mockResolvedValue(undefined);
    ipc.onDocumentEdit.mockResolvedValue(() => {});
    ipc.openConnectedDocument.mockResolvedValue({
      status: "open",
      title: "Notes",
      policy: policy(),
      kind: "google_doc",
      mark: "m",
      body: null,
      page,
    });
  });
  const state = () => editorShown().state;

  it("asks with what stays behind, and closes again for the reader", async () => {
    const holds = { comments: 2 };
    ipc.lookBeforeTurning.mockResolvedValue({ status: "looked", home: "google_drive", holds });
    await turnDocument(file, "reader");
    expect(editorShown()).toMatchObject({ state: "turning", holds, from: "reader" });
    expect(ipc.turnIntoDocument).not.toHaveBeenCalled();
    const heard: number[] = [];
    const stop = onDocumentWritten((doc) => heard.push(doc.id));
    await turnNow();
    stop();
    expect([state(), heard]).toEqual(["closed", [7]]);
  });

  it("goes on in the editor with the new document when it was pressed there", async () => {
    await turnDocument(file, "editor");
    await turnNow();
    const shown = editorShown();
    expect(shown.state === "open" && shown.session.holdsPictures).toBe(true);
    expect(ipc.followOriginal).toHaveBeenCalledWith(7);
  });

  it("is asked for the permission first", async () => {
    ipc.documentEditPolicy.mockResolvedValue(policy({ allowed: false }));
    ipc.allowConnectedEditing.mockResolvedValue(policy());
    await turnDocument(file, "reader");
    expect(state()).toBe("asking");
    await allowEditing();
    expect(state()).toBe("turning");
  });

  it("happens by itself at the first Edit, when the account is set so and nothing is lost", async () => {
    ipc.documentEditPolicy.mockResolvedValue(policy({ turns: true }));
    await editDocument(file);
    expect(ipc.turnIntoDocument).toHaveBeenCalledWith(7);
    expect(ipc.openConnectedDocument).not.toHaveBeenCalled();
    expect(state()).toBe("open");
  });

  it("asks at the first Edit when something is, and not again after a no", async () => {
    ipc.documentEditPolicy.mockResolvedValue(policy({ turns: true }));
    const holds = { suggestions: 1 };
    ipc.lookBeforeTurning.mockResolvedValue({ status: "looked", home: "google_drive", holds });
    await editDocument(file);
    expect(state()).toBe("turning");
    await stayFile();
    expect(ipc.leaveAsFile).toHaveBeenCalledWith(7);
    expect(ipc.turnIntoDocument).not.toHaveBeenCalled();
    const shown = editorShown();
    expect(shown.state === "open" && shown.session.elsewhere).toBe(true);
  });

  it("leaves the file one, and edits it, when PM can't look through it now", async () => {
    ipc.documentEditPolicy.mockResolvedValue(policy({ turns: true }));
    ipc.lookBeforeTurning.mockRejectedValue("offline");
    await editDocument(file);
    const shown = editorShown();
    expect(shown.state === "open" && shown.session.elsewhere).toBe(true);
  });

  it("says why not", async () => {
    await turnDocument(file, "reader");
    ipc.turnIntoDocument.mockResolvedValue({
      status: "refused",
      because: "not_editable",
      message: "An edit waits.",
    });
    await turnNow();
    expect(editorShown()).toMatchObject({ state: "failed", message: "An edit waits." });
  });
});
