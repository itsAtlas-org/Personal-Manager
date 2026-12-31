// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one document being edited (#1135): its text, what was last saved, and every write.
//
// It lives outside React on purpose. What someone has typed is only here until they save (there are no
// drafts on disk), so nothing that takes the page down may take it too: the vault being handed to another
// account unmounts everything in App, and the editor finds the same session, undo and all, when it comes
// back. A reload or a quit does lose it, which is why both ask first (shown.ts). A page that has frozen
// can't be asked: PM reloads it and what wasn't saved is gone (`mods::watchdog`).

import type { EditorState, Transaction } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";

import { announceWritten } from "../documentWrites";
import {
  allowConnectedEditing,
  createDocument,
  documentEditText,
  ensureSidecar,
  getDocument,
  saveDocumentText,
  setDocumentMetadata,
  sidecarStatus,
} from "../ipc";
import type {
  Document,
  DocumentEdit,
  DocumentEditPolicy,
  DocumentElsewhere,
  DocumentRefusal,
  DocumentWrite,
} from "../types";
import { type Written, writeChecked } from "./check";
import { withoutFile } from "./connectedPage";
import { editorState, type PageKind } from "./editing";
import { byteLength, hasHeavyBlock, MAX_TEXT_BYTES, openRich, tooLongFor } from "./open";
import type { Source } from "./parse";
import { docSchema as S } from "./schema";
import { serializeMarkdown } from "./serialize";
import { say, sayQuoted } from "../../kit/lib/words";
import { storedProjectName } from "../projectName";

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

export const ENGINE_READY = say("The document engine is ready. You can save now.");

/** Whether PM can save at all: a save needs the document engine, to index the text for search. */
export type EngineState =
  { state: "ready" } | { state: "working" } | { state: "missing"; failed?: string };

/** The rich editor's half: ProseMirror's state (undo included) and the text it was read from, which a
 *  file that lives elsewhere doesn't have. */
export interface RichText {
  state: EditorState;
  source: Source | null;
}

/** What the page shows, and the text it was read from. */
interface Page {
  doc: PMNode;
  source: Source | null;
}

/** A file that lives elsewhere and is edited here: a Google Doc, a Word file. Its own reader made the page
 *  out of it and its own writer takes the page back, so no Markdown comes between and nothing is lost
 *  that Markdown can't say. The file is the truth: PM's copy follows it. */
export interface ElsewhereFile {
  /** Its document in PM. */
  row: Document;
  policy: DocumentEditPolicy;
  page: PMNode;
  /** What its page can hold. */
  kind?: PageKind;
  /** Something to know about it while it is open. */
  note?: string;
  /** Write the page over the file. What it throws is said to the person as it is. `anyway` is the answer
   *  to a `looks_different`. */
  save: (page: PMNode, anyway: boolean) => Promise<ElsewhereSaved>;
  /** The file as it is now, for "Reload". */
  read: () => Promise<PMNode>;
}

export type ElsewhereSaved =
  | {
      status: "saved";
      document: Document;
      /** What to say of it, when "Saved" isn't all. */
      text?: string;
      /** The file as it is after the save, and what makes the page on screen say the same. */
      page?: PMNode;
      adopt?: (state: EditorState) => Transaction | null;
    }
  | { status: "refused"; because: DocumentRefusal; message: string };

/** Where the text of a document goes that isn't in PM's own vault: a Markdown or a text file. */
export interface TextStore {
  /** It isn't Markdown, so nothing in it is formatting. */
  onlyText: boolean;
  save: (base: string, text: string, anyway: boolean) => Promise<DocumentWrite & { text?: string }>;
  read: () => Promise<DocumentEdit>;
}

const FAILED = say("Something went wrong, and PM can't say what. Your text is still here.");

/** What PM knows of a file's dates is from the last sync, and the next one says who and when. Until then:
 *  just now. */
const justWritten = (row: Document): Document => ({
  ...row,
  source_modified_at: new Date().toISOString(),
  source_last_modified_by: null,
});

const errorWords = (e: unknown): string =>
  typeof e === "string" ? e : e instanceof Error ? e.message : FAILED;

/** What a document without a title is called. */
export const NEW_TITLE = say("New document");

/** `ingest::edit::MAX_TITLE_CHARS` and `MAX_PROJECT_CHARS`. */
export const MAX_NAME = 200;
export const TITLE_TOO_LONG = say("That title is too long (the most is {maxname} characters).", {
  maxname: MAX_NAME,
});
export const PROJECT_TOO_LONG = say(
  "That project name is too long (the most is {maxname} characters).",
  { maxname: MAX_NAME },
);
export const nameTooLong = (name: string): boolean => [...name.trim()].length > MAX_NAME;

/** A project's name as its box shows it: empty for Unsorted, which is no project. */
export const projectShown = (project: string): string => (project === "Unsorted" ? "" : project);

/** Whether that is what is in the box. */
export const isUnsorted = (typed: string): boolean =>
  /^(?:unsorted)?$/i.test(storedProjectName(typed));

const NEW_POLICY: DocumentEditPolicy = { mode: "in_place", reason: "" };

const PLAIN_ONLY = {
  text: say("This is a long document, so it's shown as Markdown."),
  tables: say(
    "This document has more table rows than PM can lay out without freezing, so it's shown as Markdown.",
  ),
  paragraph: say(
    "One paragraph in this document has more formatting than PM can lay out without freezing, so it's shown as Markdown.",
  ),
  onlyText: say("This is a plain text file, so it has no formatting."),
  misread: say(
    "PM can't show this one with its formatting and keep it exactly as it is, so it's shown as Markdown.",
  ),
};

/** Which part of the page it is about, by its first words, and what is wrong. */
function cannotSay(block: PMNode): string {
  const words = block.textContent.replace(/\s+/g, " ").trim();
  const part = words
    ? sayQuoted(words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words)
    : say("part of it");
  return say(
    "PM hasn't saved this: Markdown can't say {part} the way it looks here, so it would look different the next time you open it.",
    { part },
  );
}

let sessions = 0;

export class DocumentSession {
  /** Tells one session from another on screen: a new document has no id. */
  readonly key = ++sessions;
  /** The document in PM, or null for a new one that hasn't been saved. */
  id: number | null = null;
  title = "";
  policy: DocumentEditPolicy = NEW_POLICY;
  /** The document's row as it was last read or written: its dates, its author and its filing. */
  row: Document | null = null;
  /** The title and the project ("" for Unsorted) as their boxes have them. A save takes both. */
  typedTitle = "";
  project = "";
  /** The rich editor's text, or null while the Markdown is shown. */
  rich: RichText | null = null;
  /** The Markdown box's text; behind while the rich editor has the text. */
  plain = "";
  /** The text can only be shown as Markdown, and the one line that says why. */
  plainOnly: string | null = null;
  saving: "save" | "create" | null = null;
  /** Whose page is open in the browser, asking to let PM change files (`allowAndSave`). It can take
   *  minutes, so the window says so and offers the way out. */
  permitting: DocumentElsewhere["home"] | null = null;
  /** The last save did all it was asked to. Not the same as a "saved" notice, which other things say too,
   *  nor as `!dirty()`, which also goes by what was typed after it. */
  landed = false;
  reloading = false;
  notice: EditorNotice | null = null;
  tooLong = false;
  engine: EngineState = { state: "ready" };

  /** Where the text goes when it isn't PM's own to save. */
  private file: ElsewhereFile | null = null;
  private store: TextStore | null = null;
  /** The page as it was when the Markdown switch was turned on, and the text it said. */
  private aside: { rich: RichText; text: string } | null = null;
  /** The project the document is filed in, as its box would show it. */
  private filed = "";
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
  /** What the save on its way took, once it has taken it. */
  private sent: { page: PMNode | string; text: string; title: string; project: string } | null =
    null;
  private listeners = new Set<() => void>();
  private version = 0;

  static blank(project: string): DocumentSession {
    const s = new DocumentSession();
    s.project = s.filed = project;
    s.load("");
    return s;
  }

  static of(
    edit: DocumentEdit,
    project: string,
    row: Document | null = null,
    store: TextStore | null = null,
  ): DocumentSession {
    const s = new DocumentSession();
    s.store = store;
    s.project = s.filed = project;
    s.row = row;
    s.take(edit);
    return s;
  }

  static elsewhere(file: ElsewhereFile): DocumentSession {
    const s = new DocumentSession();
    s.file = file;
    s.row = file.row;
    s.id = file.row.id;
    s.title = s.typedTitle = file.row.title;
    s.project = s.filed = projectShown(file.row.project);
    s.policy = file.policy;
    s.showPage(file.page);
    return s;
  }

  /** The file lives elsewhere, and there is no Markdown of it. */
  get elsewhere(): boolean {
    return this.file != null;
  }

  /** The document is somebody's own file: what it is called is not PM's to change. */
  get namedElsewhere(): boolean {
    return this.file != null || this.store != null;
  }

  /** Plain text, which has no formatting to show. */
  get onlyText(): boolean {
    return !!this.store?.onlyText;
  }

  /** Something to know about the file while it is open. */
  get note(): string | null {
    return this.file?.note ?? null;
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
    this.title = this.typedTitle = edit.title;
    this.policy = edit.policy;
    this.base = edit.base_hash;
    this.load(edit.body ?? "");
  }

  private showPage(page: PMNode): void {
    const kind = this.file?.kind ?? { markdown: false };
    this.rich = { state: editorState(page, kind), source: null };
    this.savedDoc = page;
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
    if (this.store?.onlyText) {
      this.plainOnly = PLAIN_ONLY.onlyText;
      return;
    }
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
    // Only to copy it: a save hands over the page itself.
    if (!source) {
      const words = S.nodes.doc.create(null, withoutFile(doc.content));
      return { text: serializeMarkdown(words, null), misread: null };
    }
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
    return !!page?.source && page.doc !== this.wrote?.doc && hasHeavyBlock(page.doc);
  }

  /** A save has begun. Without `text` it hasn't taken anything yet: it takes what is there by then. */
  private begin(saving: "save" | "create", text?: string): void {
    this.saving = saving;
    this.landed = false;
    this.sent =
      text == null
        ? null
        : { page: this.onPage(), text, title: this.typedTitle, project: this.project };
  }

  private onPage(): PMNode | string {
    return this.rich?.state.doc ?? this.plain;
  }

  /** Something was typed that the save on its way doesn't have. */
  get typedSince(): boolean {
    const { sent } = this;
    if (!this.saving || !sent) return false;
    if (this.typedTitle !== sent.title || this.project !== sent.project) return true;
    const now = this.onPage();
    if (typeof now === "string" && typeof sent.page === "string") return now !== sent.page;
    if (typeof now !== "string" && typeof sent.page !== "string") return !now.eq(sent.page);
    // The Markdown switch was pressed meanwhile.
    return this.text() !== sent.text;
  }

  /** So the window says that it is saving before it stops. */
  private async sayFirst(saving: "save" | "create"): Promise<void> {
    this.begin(saving);
    this.changed();
    await new Promise((shown) => setTimeout(shown, 50));
    this.saving = null;
  }

  /** What the document is called while it is open: the title as it is typed. */
  get shownTitle(): string {
    return this.typedTitle.trim() || this.title || NEW_TITLE;
  }

  /** The title typed over the one the document has. An empty box is no title, and changes nothing. */
  get renamed(): boolean {
    const typed = this.typedTitle.trim();
    return typed !== "" && typed !== this.title;
  }

  /** Another project than the one the document is filed in. */
  get refiled(): boolean {
    if (this.id == null) return false;
    return isUnsorted(this.project) ? this.filed !== "" : this.project.trim() !== this.filed;
  }

  setTitle(title: string): void {
    this.typedTitle = title;
    this.touched();
  }

  setProject(project: string): void {
    this.project = project;
    this.touched();
  }

  private touched(): void {
    if (this.notice?.kind === "saved") this.notice = null;
    this.changed();
  }

  /** Whether there is something a close would lose. */
  dirty(): boolean {
    return this.renamed || this.refiled || this.textDirty();
  }

  private textDirty(): boolean {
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
    if (this.file) return;
    const units = rich ? rich.state.doc.content.size : plain.length;
    const text = () => (rich ? serializeMarkdown(rich.state.doc, rich.source) : plain);
    this.tooLong = units * 3 > MAX_TEXT_BYTES && byteLength(text()) > MAX_TEXT_BYTES;
  }

  /** The Markdown switch. A look at the Markdown and back finds the page as it was, Undo included. */
  showMarkdown(on: boolean): void {
    if (on === !this.rich || this.file) return;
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

  /** Whether Save writes this document itself: a new one, or one PM may write over. */
  get canSave(): boolean {
    return this.id == null || this.policy.mode === "in_place";
  }

  /** The title or the project in the boxes is longer than a name can be. */
  get nameTooLong(): boolean {
    return nameTooLong(this.typedTitle) || nameTooLong(this.project);
  }

  /** Save the document, with the title and the project in the boxes: over itself, or as the new document
   *  it is. What is typed while it is on its way stays unsaved. `anyway` is the answer to a `misread`
   *  notice. */
  async save(anyway = false): Promise<void> {
    if (!this.canSave || this.saving || this.reloading) return;
    if (this.tooLong || this.nameTooLong) return;
    if (this.file) return this.saveElsewhere(this.file, anyway);
    if (this.takesLong()) await this.sayFirst("save");
    const { id, project } = this;
    // What is saved already was said then.
    const text = this.toSave(anyway || !this.textDirty());
    if (typeof text !== "string") {
      this.notice = text;
      this.changed();
      return;
    }
    if (id == null) {
      const title = this.typedTitle.trim();
      this.notice = null;
      const refused = await this.make(title, isUnsorted(project) ? "" : project.trim(), text);
      if (refused) this.notice = refused;
      this.changed();
      return;
    }
    const page = this.page();
    const { renamed, refiled } = this;
    let said = say("Saved");
    this.begin("save", text);
    this.notice = null;
    this.changed();
    try {
      // The filing alone needs neither the document engine nor the text it was opened with.
      if (!refiled || renamed || this.textDirty()) {
        const title = this.typedTitle;
        const done: DocumentWrite & { text?: string } = await (this.store
          ? this.store.save(this.base ?? "", text, anyway)
          : renamed
            ? saveDocumentText(id, this.base ?? "", text, title.trim())
            : saveDocumentText(id, this.base ?? "", text));
        if (done.status === "refused") {
          this.notice = this.refusal(done);
          this.saving = null;
          this.changed();
          return;
        }
        if (this.store) done.document = justWritten(done.document);
        this.keep(done, text, page);
        said = done.text ?? said;
        if (this.typedTitle === title) this.typedTitle = this.title;
        // Not `keep`'s to do: a save says where the document is filed, not that it was filed there.
        this.filed = projectShown(done.document.project);
        if (!refiled) this.project = this.project === project ? this.filed : this.project;
      } else this.row = await getDocument(id);
      const failed = refiled ? await this.fileIn(project) : null;
      this.landed = !failed;
      this.notice = failed ?? { kind: "saved", text: said };
    } catch (e) {
      this.notice = { kind: "failed", text: errorWords(e) };
    }
    this.saving = null;
    this.changed();
  }

  private async saveElsewhere(file: ElsewhereFile, anyway: boolean): Promise<void> {
    const { project, refiled } = this;
    let said = say("Saved");
    const page = this.rich!.state.doc;
    this.begin("save", "");
    this.notice = null;
    this.changed();
    try {
      let failed: EditorNotice | null = null;
      // Saved again with nothing changed, the file is left alone.
      if (this.textDirty()) {
        const done = await file.save(page, anyway);
        if (done.status === "saved") {
          this.savedDoc = done.page ?? page;
          const { state } = this.rich!;
          const tr = done.adopt?.(state);
          if (tr) this.rich = { state: state.apply(tr), source: null };
          said = done.text ?? said;
          this.row = justWritten(done.document);
          announceWritten(this.row);
        } else failed = { kind: "refused", because: done.because, text: done.message };
      }
      if (!failed && refiled) failed = await this.fileIn(project);
      this.landed = !failed;
      this.notice = failed ?? { kind: "saved", text: said };
    } catch (e) {
      this.notice = { kind: "failed", text: errorWords(e) };
    }
    this.saving = null;
    this.changed();
  }

  /** Ask Google or Microsoft to let PM change files, and save when they do: the answer to a
   *  `needs_permission`. */
  async allowAndSave(): Promise<void> {
    if (this.id == null || this.saving || this.reloading) return;
    this.begin("save");
    this.permitting = this.policy.elsewhere?.home ?? null;
    this.notice = null;
    this.changed();
    try {
      this.policy = await allowConnectedEditing(this.id);
      this.saving = null;
      this.permitting = null;
      await this.save();
    } catch (e) {
      this.notice = { kind: "failed", text: errorWords(e) };
    }
    this.saving = null;
    this.permitting = null;
    this.changed();
  }

  /** File the document in `project`, keeping its tags, its importance and its other projects. */
  private async fileIn(project: string): Promise<EditorNotice | null> {
    const row = this.row!;
    const name = isUnsorted(project) ? say("Unsorted") : project.trim();
    try {
      const others = row.linked_projects.filter((p) => p !== name);
      const filed = await setDocumentMetadata(row.id, name, others, row.tags, row.importance);
      this.row = filed;
      this.filed = projectShown(filed.project);
      if (this.project === project) this.project = this.filed;
      announceWritten(filed);
      return null;
    } catch (e) {
      const text = say("The text is saved, but PM couldn’t move the document to “{name}” ({e}).", {
        name,
        e: errorWords(e),
      });
      return { kind: "failed", text };
    }
  }

  /** Make a new document from the text, and go on with it. Null when it was made, else why not, for
   *  the box that asked for the title and project. */
  async create(title: string, project: string): Promise<EditorNotice | null> {
    if (this.saving || this.reloading) return null;
    if (this.takesLong()) await this.sayFirst("create");
    // Asked for a second time with the same page, it is saved as it is.
    const page = this.page();
    const text = this.toSave(page != null && page.doc === this.warned);
    if (typeof text !== "string") {
      this.warned = page!.doc;
      return {
        ...text,
        text: say("{text} Press Save again to save it anyway.", { text: text.text }),
      };
    }
    return this.make(title, project, text);
  }

  private async make(title: string, project: string, text: string): Promise<EditorNotice | null> {
    const from = this.id == null ? null : { id: this.id, title: this.title };
    const page = this.page();
    const typed = { title: this.typedTitle, project: this.project };
    this.begin("create", text);
    this.changed();
    let refused: EditorNotice | null = null;
    try {
      const done = await createDocument(title, project, text, from?.id ?? null);
      if (done.status === "saved") {
        this.landed = true;
        this.id = done.document.id;
        this.policy = NEW_POLICY;
        // From here on it is a document of PM's own, whose text is Markdown.
        const wasFile = this.file != null || this.onlyText;
        const now = wasFile ? this.text() : text;
        this.file = this.store = null;
        this.keep(done, text, page, from?.id);
        if (wasFile) {
          this.load(text);
          if (now !== text) {
            // Typed while it was on its way.
            this.plain = now;
            this.showRich();
          }
        }
        this.filed = projectShown(done.document.project);
        if (from || this.typedTitle === typed.title) this.typedTitle = this.title;
        if (from || this.project === typed.project) this.project = this.filed;
        this.notice =
          from && !done.original_gone
            ? {
                kind: "saved",
                text: say("Saved as “{title}”. The original is unchanged.", {
                  title: done.document.title,
                }),
                original: from,
              }
            : {
                kind: "saved",
                text: from
                  ? say("Saved as “{title}”. The original has been deleted.", {
                      title: done.document.title,
                    })
                  : say("Saved as “{title}”", { title: done.document.title }),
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
    if (this.namedElsewhere) return;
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
    this.row = done.document;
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
      if (this.file) {
        const page = await this.file.read();
        if (text() === before) {
          this.showPage(page);
          this.notice = null;
        }
        this.reloading = false;
        this.changed();
        return;
      }
      const edit = await (this.store ? this.store.read() : documentEditText(this.id));
      if (text() !== before) {
        // Typed meanwhile, which nobody said could go. What asked for the reload is still said.
      } else if (edit.body == null) this.notice = { kind: "failed", text: edit.policy.reason };
      else {
        this.take(edit);
        this.project = this.filed;
        this.notice = null;
      }
    } catch (e) {
      this.notice = { kind: "failed", text: errorWords(e) };
    }
    this.reloading = false;
    this.changed();
  }
}
