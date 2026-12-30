// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which document the editor is open on, for everything that opens one: the reader, the Documents tab, a
// right-click menu, Ctrl K. The editor itself (ProseMirror and the Markdown codec) is only loaded when
// one is opened, so nothing here may import it.
//
// It is also where everything that would lose what is typed asks first (`beforeLosingText`): closing the
// document, whatever starts the page again, and a quit, which the backend holds for it (`quitHeld`).

import { useSyncExternalStore } from "react";

import { answerQuit, documentEditText } from "../ipc";
import type { Document } from "../types";
import type { DocumentSession, ElsewhereFile } from "./session";

export type EditorShown =
  | { state: "closed" }
  | { state: "opening"; title: string }
  | { state: "failed"; title: string; message: string }
  | { state: "open"; session: DocumentSession };

const FAILED = "Something went wrong, and PM can't say what.";

const words = (e: unknown): string =>
  typeof e === "string" ? e : e instanceof Error ? e.message : FAILED;

let shown: EditorShown = { state: "closed" };
let asked = 0;
const listeners = new Set<() => void>();

function show(next: EditorShown): void {
  shown = next;
  listeners.forEach((l) => l());
}

export const editorShown = (): EditorShown => shown;

export function useEditorShown(): EditorShown {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, editorShown);
}

/** Open the editor. Does nothing while another document is open: it may hold unsaved text. */
async function open(title: string, make: () => Promise<EditorShown>): Promise<void> {
  if (shown.state === "open" || shown.state === "opening") return;
  const mine = ++asked;
  show({ state: "opening", title });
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

export function editDocument(doc: Document): Promise<void> {
  return open(doc.title, async () => {
    const [edit, { DocumentSession }] = await Promise.all([
      documentEditText(doc.id),
      import("./session"),
    ]);
    return edit.body == null
      ? { state: "failed", title: edit.title, message: edit.policy.reason }
      : { state: "open", session: DocumentSession.of(edit, place(doc.project), doc) };
  });
}

/** A file that lives elsewhere, once its reader has made a page of it. */
export function editElsewhere(title: string, read: () => Promise<ElsewhereFile>): Promise<void> {
  return open(title, async () => {
    const [file, { DocumentSession }] = await Promise.all([read(), import("./session")]);
    return { state: "open", session: DocumentSession.elsewhere(file) };
  });
}

/** A new, empty document, to be filed in `project` ("" for Unsorted) unless that is changed. */
export function newDocument(project = ""): Promise<void> {
  return open("New document", async () => {
    const { DocumentSession } = await import("./session");
    return { state: "open", session: DocumentSession.blank(place(project)) };
  });
}

export function closeEditor(): void {
  asked++;
  show({ state: "closed" });
}

// --- what would lose the text --------------------------------------------------------------------------

/** Whether closing now would lose something: text not saved yet, or a save still on its way. */
export const editorHoldsText = (): boolean =>
  shown.state === "open" && (shown.session.dirty() || shown.session.saving != null);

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
  if (editorHoldsText()) setAsk({ by, go });
  else go();
}

export function answerUnsavedAsk(discard: boolean): void {
  const was = ask;
  setAsk(null);
  if (discard) was?.go();
}

/** The text nothing has saved, for "Copy my text". */
export const unsavedText = (): string => (shown.state === "open" ? shown.session.text() : "");

let waitingForSave = false;

/** The backend holds a quit (src-tauri/src/unsaved.rs). It is told at once that this has it, or it
 *  would take the page for dead and quit. A save on its way is waited for, unless PM is asked to quit
 *  again meanwhile: then the person decides. */
export function quitHeld(): void {
  void answerQuit(false).catch(() => {});
  const go = () => void answerQuit(true).catch(() => {});
  const session = shown.state === "open" ? shown.session : null;
  if (session?.saving == null || waitingForSave) {
    waitingForSave = false;
    beforeLosingText("quit", go);
    return;
  }
  waitingForSave = true;
  const stop = session.subscribe(() => {
    if (session.saving != null) return;
    stop();
    if (!waitingForSave) return;
    waitingForSave = false;
    beforeLosingText("quit", go);
  });
}

/** Call `report` each time the editor starts or stops holding text a quit would lose. */
export function watchUnsavedText(report: (unsaved: boolean) => void): () => void {
  let last = false;
  let leaveSession: (() => void) | undefined;
  const look = () => {
    const now = editorHoldsText();
    if (now === last) return;
    last = now;
    report(now);
  };
  const follow = () => {
    leaveSession?.();
    leaveSession = shown.state === "open" ? shown.session.subscribe(look) : undefined;
    look();
  };
  listeners.add(follow);
  follow();
  return () => {
    listeners.delete(follow);
    leaveSession?.();
  };
}
