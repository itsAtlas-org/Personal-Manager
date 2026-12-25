// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one document being edited (#1135): its text, what was last saved, and every write.
//
// It lives outside React on purpose. What someone has typed is only here until they save (there are no
// drafts on disk), so nothing that takes the page down may take it too: the vault being handed to another
// account unmounts everything in App, and the editor finds the same session, undo and all, when it comes
// back. A reload or a quit does lose it, which is why both ask first (shown.ts). A page that has frozen
// can't be asked: PM reloads it and what wasn't saved is gone (`mods::watchdog`).

import type { EditorState } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";

import { announceWritten } from "../documentWrites";
import {
  createDocument,
  documentEditText,
  ensureSidecar,
  saveDocumentText,
  sidecarStatus,
} from "../ipc";
import type { DocumentEdit, DocumentEditPolicy, DocumentRefusal, DocumentWrite } from "../types";
import { type Written, writeChecked } from "./check";
import { editorState } from "./editing";
import { byteLength, hasHeavyBlock, MAX_TEXT_BYTES, openRich, tooLongFor } from "./open";
import type { Source } from "./parse";
import { serializeMarkdown } from "./serialize";

/** What the footer says after a write. */
export type EditorNotice =
  | { kind: "saved"; text: string; original?: { id: number; title: string } }
  | { kind: "refused"; because: DocumentRefusal; text: string }
  | { kind: "failed"; text: string }
  /** Nothing was written: the text would be read back as something else than the page shows. */
  | { kind: "misread"; text: string };

/** Refused for the document engine alone. Its own note says so (EngineNote), so this isn't said twice. */
export const noEngine = (n: EditorNotice): boolean =>
  n.kind === "refused" && n.because === "engine_not_ready";

export const ENGINE_READY = "The document engine is ready. You can save now.";

/** Whether PM can save at all: a save needs the document engine, to index the text for search. */
export type EngineState =
  { state: "ready" } | { state: "working" } | { state: "missing"; failed?: string };

/** The rich editor's half: ProseMirror's state (undo included) and the text it was read from. */
export interface RichText {
  state: EditorState;
  source: Source;
}

/** What the page shows, and the text it was read from. */
interface Page {
  doc: PMNode;
  source: Source;
}

const FAILED = "Something went wrong, and PM can't say what. Your text is still here.";

const errorWords = (e: unknown): string =>
  typeof e === "string" ? e : e instanceof Error ? e.message : FAILED;

const NEW_POLICY: DocumentEditPolicy = { mode: "in_place", reason: "" };

const PLAIN_ONLY = {
  text: "This is a long document, so it's shown as Markdown.",
  tables:
    "This document has more table rows than PM can lay out without freezing, so it's shown as Markdown.",
  paragraph:
    "One paragraph in this document has more formatting than PM can lay out without freezing, so it's shown as Markdown.",
  misread:
    "PM can't show this one with its formatting and keep it exactly as it is, so it's shown as Markdown.",
};

/** Which part of the page it is about, by its first words, and what is wrong. */
function cannotSay(block: PMNode): string {
  const words = block.textContent.replace(/\s+/g, " ").trim();
  const part = words
    ? `“${words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words}”`
    : "part of it";
  return `PM hasn't saved this: Markdown can't say ${part} the way it looks here, so it would look different the next time you open it.`;
}

export class DocumentSession {
  /** The document in PM, or null for a new one that hasn't been saved. */
  id: number | null = null;
  title = "";
  policy: DocumentEditPolicy = NEW_POLICY;
  /** Where Save as and a new document are filed unless it is changed. */
  project = "";
  /** The rich editor's text, or null while the Markdown is shown. */
  rich: RichText | null = null;
  /** The Markdown box's text; behind while the rich editor has the text. */
  plain = "";
  /** The text can only be shown as Markdown, and the one line that says why. */
  plainOnly: string | null = null;
  saving: "save" | "create" | null = null;
  reloading = false;
  notice: EditorNotice | null = null;
  tooLong = false;
  engine: EngineState = { state: "ready" };

  /** The page as it was when the Markdown switch was turned on, and the text it said. */
  private aside: { rich: RichText; text: string } | null = null;
  private base: string | null = null;
  private savedText = "";
  /** The document `savedText` reads as, for comparing without writing the whole text out. */
  private savedDoc: PMNode | null = null;
  /** What the page was read from when `savedDoc` was on it. Read from another text, the same page can
   *  stand for other Markdown: a table lined up, a list numbered another way. */
  private savedFrom: Source | null = null;
  /** The page Save as said it can't write as it looks. */
  private warned: PMNode | null = null;
  /** The page as it was last written out: a long one takes a moment. */
  private wrote: (Page & { written: Written }) | null = null;
  private listeners = new Set<() => void>();
  private version = 0;

  static blank(project: string): DocumentSession {
    const s = new DocumentSession();
    s.project = project;
    s.load("");
    return s;
  }

  static of(edit: DocumentEdit, project: string): DocumentSession {
    const s = new DocumentSession();
    s.project = project;
    s.take(edit);
    return s;
  }

  // --- for React ---

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  snapshot = (): number => this.version;
  private changed(): void {
    this.version += 1;
    this.listeners.forEach((l) => l());
  }

  // --- the text ---

  private take(edit: DocumentEdit): void {
    this.id = edit.id;
    this.title = edit.title;
    this.policy = edit.policy;
    this.base = edit.base_hash;
    this.load(edit.body ?? "");
  }

  private load(text: string): void {
    this.savedText = text;
    this.plain = text;
    this.aside = null;
    this.savedDoc = null;
    this.savedFrom = null;
    this.rich = null;
    this.plainOnly = null;
    this.showRich();
    this.measure();
  }

  /** Put the text in the rich editor, if it can hold it. */
  private showRich(): void {
    const parsed = openRich(this.plain);
    if (!parsed) {
      this.plainOnly = PLAIN_ONLY[tooLongFor(this.plain) ?? "misread"];
      return;
    }
    this.plainOnly = null;
    this.rich = { state: editorState(parsed.doc), source: parsed.source };
    this.compareWith(parsed.doc);
  }

  /** The page now shows `this.plain`, as `doc`: what of it is saved. */
  private compareWith(doc: PMNode): void {
    const same = this.plain === this.savedText;
    this.savedDoc = same ? doc : (openRich(this.savedText)?.doc ?? null);
    this.savedFrom = same ? this.rich!.source : null;
  }

  private page(): Page | null {
    return this.rich && { doc: this.rich.state.doc, source: this.rich.source };
  }

  /** The document as Markdown, as it is now. */
  text(): string {
    return this.writeOut().text;
  }

  /** The same, and the block of the page it would not be read back as, if there is one. */
  private writeOut(): Written {
    const page = this.page();
    if (!page) return { text: this.plain, misread: null };
    const { doc, source } = page;
    if (this.wrote?.doc !== doc || this.wrote.source !== source) {
      let written: Written;
      try {
        written = writeChecked(doc, source);
      } catch {
        // Not to be trusted with somebody's words unseen, and not to be lost either.
        written = { text: serializeMarkdown(doc, source), misread: doc };
      }
      this.wrote = { ...page, written };
    }
    return this.wrote.written;
  }

  /** The text to save, or why it isn't without being asked for again: what the page shows is what is
   *  saved, or the person hears that it won't be. */
  private toSave(anyway: boolean): string | EditorNotice {
    const { text, misread } = this.writeOut();
    if (!misread || anyway) return text;
    return { kind: "misread", text: cannotSay(misread) };
  }

  /** Whether something was pasted that a document wouldn't open as a page with: it takes seconds to
   *  write, and nothing in the window moves meanwhile. */
  private takesLong(): boolean {
    const page = this.page();
    return !!page && page.doc !== this.wrote?.doc && hasHeavyBlock(page.doc);
  }

  /** So the window says that it is saving before it stops. */
  private async sayFirst(saving: "save" | "create"): Promise<void> {
    this.saving = saving;
    this.changed();
    await new Promise((shown) => setTimeout(shown, 50));
    this.saving = null;
  }

  /** Whether there is something a close would lose. */
  dirty(): boolean {
    if (!this.rich) return this.plain !== this.savedText;
    if (!this.savedDoc || !this.rich.state.doc.eq(this.savedDoc)) return true;
    return this.rich.source !== this.savedFrom && this.text() !== this.savedText;
  }

  /** Whether there is any text to make a new document from. */
  empty(): boolean {
    return this.rich
      ? this.rich.state.doc.textContent === "" && this.rich.state.doc.childCount === 1
      : this.plain.trim() === "";
  }

  setState(state: EditorState): void {
    if (!this.rich) return;
    const typed = state.doc !== this.rich.state.doc;
    this.rich = { ...this.rich, state };
    if (typed) {
      this.forgetMisread();
      this.typed();
    }
    this.changed();
  }

  /** What couldn't be written may be gone from the page now, or be looked at as Markdown. */
  private forgetMisread(): void {
    if (this.notice?.kind === "misread") this.notice = null;
  }

  setPlain(text: string): void {
    this.plain = text;
    this.typed();
    this.changed();
  }

  /** "Saved" stops being true at the next key. A refusal or a failure stays until something is done. */
  private typed(): void {
    if (this.notice?.kind === "saved") this.notice = null;
    this.measure();
  }

  /** Every character is one to three bytes for each of the units it is counted in, so the text is only
   *  written out and measured near the limit. */
  private measure(): void {
    const { rich, plain } = this;
    const units = rich ? rich.state.doc.content.size : plain.length;
    const text = () => (rich ? serializeMarkdown(rich.state.doc, rich.source) : plain);
    this.tooLong = units * 3 > MAX_TEXT_BYTES && byteLength(text()) > MAX_TEXT_BYTES;
  }

  /** The Markdown switch. A look at the Markdown and back finds the page as it was, Undo included. */
  showMarkdown(on: boolean): void {
    if (on === !this.rich) return;
    this.forgetMisread();
    if (on) {
      this.plain = this.text();
      this.aside = { rich: this.rich!, text: this.plain };
      this.rich = null;
      this.plainOnly = null;
    } else if (this.aside?.text === this.plain) {
      this.rich = this.aside.rich;
      this.compareWith(this.rich.state.doc);
    } else this.showRich();
    this.measure();
    this.changed();
  }

  // --- writing ---

  /** Too long for the page, so the Markdown switch has nothing to go back to. */
  get longText(): boolean {
    return !this.rich && tooLongFor(this.plain) != null;
  }

  get canSave(): boolean {
    return this.id != null && this.policy.mode === "in_place";
  }

  /** Save over the document. What is typed while it is on its way stays unsaved. `anyway` is the answer
   *  to a `misread` notice. */
  async save(anyway = false): Promise<void> {
    if (!this.canSave || this.saving || this.reloading || this.tooLong) return;
    if (this.takesLong()) await this.sayFirst("save");
    const id = this.id!;
    // What is saved already was said then.
    const text = this.toSave(anyway || !this.dirty());
    if (typeof text !== "string") {
      this.notice = text;
      this.changed();
      return;
    }
    const page = this.page();
    this.saving = "save";
    this.notice = null;
    this.changed();
    try {
      const done = await saveDocumentText(id, this.base ?? "", text);
      if (done.status === "saved") {
        this.keep(done, text, page);
        this.notice = { kind: "saved", text: "Saved" };
      } else this.notice = this.refusal(done);
    } catch (e) {
      this.notice = { kind: "failed", text: errorWords(e) };
    }
    this.saving = null;
    this.changed();
  }

  /** Make a new document from the text, and go on with it. Null when it was made, else why not, for
   *  the box that asked for the title and project. */
  async create(title: string, project: string): Promise<EditorNotice | null> {
    if (this.saving || this.reloading) return null;
    if (this.takesLong()) await this.sayFirst("create");
    const from = this.id == null ? null : { id: this.id, title: this.title };
    // Asked for a second time with the same page, it is saved as it is.
    const page = this.page();
    const text = this.toSave(page != null && page.doc === this.warned);
    if (typeof text !== "string") {
      this.warned = page!.doc;
      return { ...text, text: `${text.text} Press Save again to save it anyway.` };
    }
    this.saving = "create";
    this.changed();
    let refused: EditorNotice | null = null;
    try {
      const done = await createDocument(title, project, text, from?.id ?? null);
      if (done.status === "saved") {
        this.id = done.document.id;
        this.policy = NEW_POLICY;
        this.project = done.document.project === "Unsorted" ? "" : done.document.project;
        this.keep(done, text, page, from?.id);
        this.notice =
          from && !done.original_gone
            ? {
                kind: "saved",
                text: `Saved as “${done.document.title}”. The original is unchanged.`,
                original: from,
              }
            : {
                kind: "saved",
                text: `Saved as “${done.document.title}”${from ? ". The original has been deleted." : ""}`,
              };
      } else refused = this.refusal(done);
    } catch (e) {
      refused = { kind: "failed", text: errorWords(e) };
    }
    this.saving = null;
    this.changed();
    return refused;
  }

  private refusal(done: Extract<DocumentWrite, { status: "refused" }>): EditorNotice {
    // Always another object, which is what brings its note back into view (IntoView).
    if (done.because === "engine_not_ready") {
      this.engine = this.engine.state === "ready" ? { state: "missing" } : { ...this.engine };
    }
    return { kind: "refused", because: done.because, text: done.message };
  }

  // --- the document engine, which a save can't do without ---

  /** Asked as the editor opens, so nobody finds out at the first save. */
  async checkEngine(): Promise<void> {
    try {
      const now = await sidecarStatus();
      if (now.state === "installing") return await this.setUpEngine();
      this.engine =
        now.state === "ready"
          ? { state: "ready" }
          : { state: "missing", failed: now.state === "error" ? now.message : undefined };
    } catch {
      // A save says it if there is something to say.
    }
    this.changed();
  }

  /** Set it up here, with the text kept: a long download the first time. */
  async setUpEngine(): Promise<void> {
    if (this.engine.state === "working") return;
    this.engine = { state: "working" };
    this.changed();
    try {
      await ensureSidecar();
      const { notice } = this;
      // Not after a save that worked meanwhile, and anything else still being said stays: the document
      // has changed, say, or search still has the old text.
      const free = !notice || notice.kind === "saved" || noEngine(notice);
      if (this.engine.state === "working" && free) {
        this.notice = { kind: "saved", text: ENGINE_READY };
      }
      this.engine = { state: "ready" };
    } catch (e) {
      if (this.engine.state === "working") {
        this.engine = { state: "missing", failed: errorWords(e) };
      }
    }
    this.changed();
  }

  private keep(
    done: Extract<DocumentWrite, { status: "saved" }>,
    text: string,
    page: Page | null,
    copyOf?: number,
  ): void {
    this.base = done.base_hash;
    this.title = done.document.title;
    this.savedText = text;
    // The Markdown switch may have been pressed while the save was on its way.
    this.savedDoc = this.rich ? (page?.doc ?? openRich(text)?.doc ?? null) : null;
    this.savedFrom = page?.source ?? null;
    // A page the file doesn't say isn't gone back to once the file is saved.
    if (!this.rich && this.wrote?.written.misread) this.aside = null;
    // A sync can have set it up since it was last asked about.
    this.engine = { state: "ready" };
    if (done.changed) announceWritten(done.document, copyOf);
  }

  /** Take the document as it is in the vault now, and drop what was typed. */
  async reload(): Promise<void> {
    if (this.id == null || this.saving || this.reloading) return;
    this.reloading = true;
    this.changed();
    const text = () => this.rich?.state.doc ?? this.plain;
    const before = text();
    try {
      const edit = await documentEditText(this.id);
      if (text() !== before) {
        // Typed meanwhile, which nobody said could go. What asked for the reload is still said.
      } else if (edit.body == null) this.notice = { kind: "failed", text: edit.policy.reason };
      else {
        this.take(edit);
        this.notice = null;
      }
    } catch (e) {
      this.notice = { kind: "failed", text: errorWords(e) };
    }
    this.reloading = false;
    this.changed();
  }
}
