// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which document the editor is open on, for everything that opens one: the reader, the Documents tab, a
// right-click menu, Ctrl K. The editor itself (ProseMirror and the Markdown codec) is only loaded when
// one is opened, so nothing here may import it.
//
// It is also where everything that would lose what is typed asks first (`beforeLosingText`): closing the
// document, whatever starts the page again, and a quit, which the backend holds for it (`quitHeld`).
//
// Closing a document while it is being saved closes it at once. Its session stays here until the save is
// done (`useLeftSaving`), and longer if it wasn't: then the text is only there, and PM says so.

import { useSyncExternalStore } from "react";

import { announceWritten } from "../documentWrites";
import {
  allowConnectedEditing,
  answerQuit,
  documentEditPolicy,
  documentEditText,
  leaveAsFile,
  followOriginal,
  lookBeforeTurning,
  onDocumentEdit,
  turnIntoDocument,
} from "../ipc";
import { stopSignInsFor } from "../signInPages";
import type { Document, DocumentElsewhere, FileHolds } from "../types";
import type { DocumentSession } from "./session";
import { say } from "../../kit/lib/words";

export type EditorShown =
  | { state: "closed" }
  /** `waitingFor` is set while Google's or Microsoft's page is open in the browser, which can take minutes. */
  | {
      state: "opening";
      title: string;
      waitingFor?: DocumentElsewhere["home"];
      /** What takes the time, when it isn't the opening. */
      doing?: string;
    }
  /** PM may only read the account this one is in: the first Edit asks for more, and goes on with `next`. */
  | {
      state: "asking";
      title: string;
      home: DocumentElsewhere["home"];
      next: () => Promise<EditorShown>;
    }
  /** What a file has that a document of PM's can't hold, before it becomes one. */
  | {
      state: "turning";
      title: string;
      home: DocumentElsewhere["home"];
      doc: Document;
      holds: FileHolds;
      from: TurnedFrom;
    }
  | { state: "failed"; title: string; message: string }
  | { state: "open"; session: DocumentSession };

/** Where "Turn into a PM document" was pressed, or that it was Edit, for an account whose files all become
 *  documents. */
export type TurnedFrom = "reader" | "editor" | "edit";

const FAILED = say("Something went wrong, and PM can't say what.");

const words = (e: unknown): string =>
  typeof e === "string" ? e : e instanceof Error ? e.message : FAILED;

let shown: EditorShown = { state: "closed" };
let asked = 0;
const listeners = new Set<() => void>();

/** Closed while they were being saved, each with what stops listening to it. */
const left = new Map<DocumentSession, () => void>();
let leftNow: readonly DocumentSession[] = [];

const tell = (): void => listeners.forEach((l) => l());

function show(next: EditorShown): void {
  shown = next;
  tell();
}

function onChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export const editorShown = (): EditorShown => shown;

export function useEditorShown(): EditorShown {
  return useSyncExternalStore(onChange, editorShown);
}

let takesDrops = false;

/** The editor puts files dropped on PM's window into its document, for as long as this is on. */
export function takeDrops(on: boolean): void {
  takesDrops = on;
}

/** Whether what is dropped now is the editor's: every view hears of a drop, wherever it was. */
export const dropsAreTheEditors = (): boolean => takesDrops;

/** The documents that go on being saved with no window, and those whose save came to nothing. */
export const leftSaving = (): readonly DocumentSession[] => leftNow;

export const useLeftSaving = (): readonly DocumentSession[] =>
  useSyncExternalStore(onChange, leftSaving);

function takeBack(session: DocumentSession): void {
  left.get(session)?.();
  left.delete(session);
  leftNow = [...left.keys()];
}

function leaveSaving(session: DocumentSession): void {
  const stop = session.subscribe(() => {
    if (session.saving == null && session.landed) takeBack(session);
    else leftNow = [...left.keys()];
    tell();
  });
  left.set(session, stop);
  leftNow = [...left.keys()];
}

/** Show a document that was left while it was being saved, as it was left. */
export function goBackTo(session: DocumentSession): void {
  beforeLosingText("close", () => {
    // Saved while the question was up.
    if (!left.has(session)) return;
    closeEditor();
    takeBack(session);
    show({ state: "open", session });
  });
}

/** Open the editor. Does nothing while another document is open: it may hold unsaved text. */
async function open(
  title: string,
  make: () => Promise<EditorShown>,
  about: { waitingFor?: DocumentElsewhere["home"]; doing?: string } = {},
): Promise<void> {
  if (shown.state === "open" || shown.state === "opening") return;
  const mine = ++asked;
  show({ state: "opening", title, ...about });
  let next: EditorShown;
  try {
    next = await make();
  } catch (e) {
    next = { state: "failed", title, message: words(e) };
  }
  // Closed while it was opening.
  if (mine !== asked) return;
  show(next);
  if (next.state === "open") void next.session.checkEngine();
}

const place = (project: string) => (project === "Unsorted" ? "" : project);

/** What the backend calls the sign-in that asks to change files there (`ask_for_it` in connected_edit.rs). */
export const editingSignIn = (home: DocumentElsewhere["home"]): string =>
  home === "one_drive" ? say("OneDrive editing") : say("Google Drive editing");

const openConnected = async (doc: Document): Promise<EditorShown> => {
  const connected = await import("./connected");
  return { state: "open", session: await connected.openConnected(doc) };
};

/** `next`, once PM may change files there. */
async function onceAllowed(
  doc: Document,
  next: (at: DocumentElsewhere) => Promise<EditorShown>,
): Promise<EditorShown> {
  const { elsewhere, reason } = await documentEditPolicy(doc.id);
  if (!elsewhere) return { state: "failed", title: doc.title, message: reason };
  if (elsewhere.allowed) return next(elsewhere);
  return {
    state: "asking",
    title: doc.title,
    home: elsewhere.home,
    next: async () => {
      const allowed = await allowConnectedEditing(doc.id);
      return next(allowed.elsewhere ?? elsewhere);
    },
  };
}

/** The yes to `asking`: the provider's own page opens in the browser, and the document after it. */
export function allowEditing(): Promise<void> {
  if (shown.state !== "asking") return Promise.resolve();
  return open(shown.title, shown.next, { waitingFor: shown.home });
}

const editThere = (doc: Document): Promise<void> =>
  open(doc.title, () =>
    onceAllowed(
      doc,
      async ({ turns }) => (turns ? await turnFirst(doc) : null) ?? openConnected(doc),
    ),
  );

// --- files that become documents -----------------------------------------------------------------

/** The edit of a file whose account's files all become documents. Null when it stays one this time: there
 *  is no internet, say. */
async function turnFirst(doc: Document): Promise<EditorShown | null> {
  const found = await lookBeforeTurning(doc.id).catch(() => null);
  if (found?.status !== "looked") return null;
  const { home, holds } = found;
  if (Object.keys(holds).length) {
    return { state: "turning", title: doc.title, home, doc, holds, from: "edit" };
  }
  const done = await turnIntoDocument(doc.id).catch(() => null);
  if (done?.status !== "done") return null;
  announceWritten(done.document);
  return openOwn(done.document);
}

/** Look through a file and ask whether to make it a document of PM's own. */
export const turnDocument = (doc: Document, from: TurnedFrom): Promise<void> =>
  open(
    doc.title,
    () =>
      onceAllowed(doc, async () => {
        const found = await lookBeforeTurning(doc.id);
        if (found.status === "refused") throw new Error(found.message);
        const { home, holds } = found;
        return { state: "turning", title: doc.title, home, doc, holds, from };
      }),
    { doing: say("Looking through the document…") },
  );

/** The yes to `turning`. */
export function turnNow(): Promise<void> {
  if (shown.state !== "turning") return Promise.resolve();
  const { doc, from, title } = shown;
  const make = async (): Promise<EditorShown> => {
    const done = await turnIntoDocument(doc.id);
    if (done.status === "refused") throw new Error(done.message);
    announceWritten(done.document);
    return from === "reader" ? { state: "closed" } : openOwn(done.document);
  };
  return open(title, make, { doing: say("Turning it into a PM document…") });
}

/** The no: the file stays one, and is edited if that is what it was about. */
export function stayFile(): Promise<void> {
  if (shown.state !== "turning") return Promise.resolve();
  const { doc, from, title } = shown;
  if (from === "reader") {
    closeEditor();
    return Promise.resolve();
  }
  return open(title, async () => {
    // It isn't asked about again.
    if (from === "edit") await leaveAsFile(doc.id).catch(() => {});
    return openConnected(doc);
  });
}

/** PM lost the yes to change the file a document of its own stays in step with: its account was disconnected
 *  and is back. Ask as the first Edit does. */
export function followAgain(doc: Document, home: DocumentElsewhere["home"]): void {
  if (shown.state === "open" || shown.state === "opening") return;
  const next = async (): Promise<EditorShown> => {
    await allowConnectedEditing(doc.id);
    await followOriginal(doc.id);
    return { state: "closed" };
  };
  show({ state: "asking", title: doc.title, home, next });
}

/** A document that has an original in the cloud, or had one. */
export const hasOriginal = (doc: Pick<Document, "source_type" | "source_id">): boolean =>
  doc.source_type === "vault" && /^(?:gdrive|onedrive):/.test(doc.source_id ?? "");

let followed = false;

/** What is changed in the original of the document on screen comes into its text. */
function listenForOriginals(): void {
  if (followed) return;
  followed = true;
  void onDocumentEdit((id) => {
    const session = current();
    if (session?.id === id) void session.catchUp();
  }).catch(() => {
    followed = false;
  });
}

export function editDocument(doc: Document): Promise<void> {
  // The file may not have it yet, and nothing else may have it at all.
  const mine = leftNow.find((s) => s.id === doc.id);
  if (mine) {
    if (shown.state !== "open" && shown.state !== "opening") goBackTo(mine);
    return Promise.resolve();
  }
  if (doc.source_type === "index_only") return editThere(doc);
  return open(doc.title, () => openOwn(doc));
}

async function openOwn(doc: Document): Promise<EditorShown> {
  const [edit, { DocumentSession }] = await Promise.all([
    documentEditText(doc.id),
    import("./session"),
  ]);
  if (edit.body == null) {
    return { state: "failed", title: edit.title, message: edit.policy.reason };
  }
  if (hasOriginal(doc)) {
    listenForOriginals();
    void followOriginal(doc.id).catch(() => {});
  }
  return { state: "open", session: DocumentSession.of(edit, place(doc.project), doc) };
}

/** A new, empty document, to be filed in `project` ("" for Unsorted) unless that is changed. */
export function newDocument(project = ""): Promise<void> {
  return open(say("New document"), async () => {
    const { DocumentSession } = await import("./session");
    return { state: "open", session: DocumentSession.blank(place(project)) };
  });
}

/** Whether a file is being written, and not still waiting for Google or Microsoft to allow it. */
const writing = (session: DocumentSession): boolean =>
  session.saving != null && session.permitting == null;

/** Close the window. A save on its way goes on without it; a wait for Google or Microsoft ends with it, so
 *  nothing is left asking. */
export function closeEditor(): void {
  asked++;
  const waiting =
    shown.state === "opening"
      ? shown.waitingFor
      : shown.state === "open"
        ? shown.session.permitting
        : null;
  if (waiting) stopSignInsFor(editingSignIn(waiting));
  if (shown.state === "open" && writing(shown.session)) leaveSaving(shown.session);
  show({ state: "closed" });
}

/** Close the window and let go of every text, saved or not. */
export function dropAllText(): void {
  [...left.keys()].forEach(takeBack);
  asked++;
  show({ state: "closed" });
}

// --- what would lose the text --------------------------------------------------------------------------

const current = (): DocumentSession | null => (shown.state === "open" ? shown.session : null);

/** Every session whose text is only here: not saved yet, or a save still on its way. */
function holding(): DocumentSession[] {
  const session = current();
  const kept = leftNow.filter((s) => s.saving != null || !s.landed);
  return session && (session.dirty() || session.saving != null) ? [session, ...kept] : kept;
}

/** Whether PM's end would lose something. */
export const editorHoldsText = (): boolean => holding().length > 0;

/** Whether closing the document would. A save on its way goes on, so only what came after it. */
function closingLoses(): boolean {
  const session = current();
  if (!session) return false;
  return session.saving != null ? session.typedSince : session.dirty();
}

/** What would lose the text: closing the document, quitting PM, or something that starts PM again on
 *  another vault or version ("restart"). */
export type LosingBy = "close" | "quit" | "restart";

export interface UnsavedAsk {
  by: LosingBy;
  /** "Discard": what was asked for goes ahead. */
  go: () => void;
}

let ask: UnsavedAsk | null = null;
const askListeners = new Set<() => void>();

function setAsk(next: UnsavedAsk | null): void {
  ask = next;
  askListeners.forEach((l) => l());
}

/** The question on screen, for the one dialog that draws it (components/docEditor/UnsavedQuestion). */
export function useUnsavedAsk(): UnsavedAsk | null {
  return useSyncExternalStore(
    (l) => {
      askListeners.add(l);
      return () => askListeners.delete(l);
    },
    () => ask,
  );
}

/** Do `go`, after asking "Discard changes?" if that would lose something. Only one question is ever up:
 *  a second takes the first one's place. */
export function beforeLosingText(by: LosingBy, go: () => void): void {
  if (!(by === "close" ? closingLoses() : editorHoldsText())) return go();
  const session = current();
  if (by !== "close" || session?.saving == null) return setAsk({ by, go });
  // Asked about what was typed after Save. If that save has failed by the time of the answer, there is
  // more to lose than was said: the document stays, and says what went wrong.
  setAsk({
    by,
    go: () => {
      if (session.saving != null || session.landed) go();
    },
  });
}

export function answerUnsavedAsk(discard: boolean): void {
  const was = ask;
  setAsk(null);
  if (discard) was?.go();
}

/** The text nothing has saved, for "Copy my text". */
export const unsavedText = (): string =>
  holding()
    .map((s) => s.text())
    .join("\n\n");

/** Call `look` now, and each time a session comes, goes or changes. */
function watchSessions(look: () => void): () => void {
  let leave: (() => void)[] = [];
  const follow = () => {
    leave.forEach((stop) => stop());
    const session = current();
    leave = (session ? [session, ...leftNow] : leftNow).map((s) => s.subscribe(look));
    look();
  };
  const stop = onChange(follow);
  follow();
  return () => {
    stop();
    leave.forEach((l) => l());
  };
}

let waitingForSave = false;

/** The backend holds a quit (src-tauri/src/unsaved.rs). It is told at once that this has it, or it
 *  would take the page for dead and quit. A save on its way is waited for, unless PM is asked to quit
 *  again meanwhile: then the person decides. */
export function quitHeld(): void {
  void answerQuit(false).catch(() => {});
  const go = () => void answerQuit(true).catch(() => {});
  const saving = () => holding().some(writing);
  if (!saving() || waitingForSave) {
    waitingForSave = false;
    beforeLosingText("quit", go);
    return;
  }
  waitingForSave = true;
  const stop = watchSessions(() => {
    if (saving()) return;
    stop();
    if (!waitingForSave) return;
    waitingForSave = false;
    beforeLosingText("quit", go);
  });
}

/** Call `report` each time the editor starts or stops holding text a quit would lose. */
export function watchUnsavedText(report: (unsaved: boolean) => void): () => void {
  let last = false;
  return watchSessions(() => {
    const now = editorHoldsText();
    if (now === last) return;
    last = now;
    report(now);
  });
}
