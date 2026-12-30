// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which document the editor is open on, for everything that opens one: the reader, the Documents tab, a
// right-click menu, Ctrl K. The editor itself (ProseMirror and the Markdown codec) is only loaded when
// one is opened, so nothing here may import it.
//
// It is also where everything that would lose what is typed asks first (`beforeLosingText`): closing the
// document, whatever starts the page again, and a quit, which the backend holds for it (`quitHeld`).

import { useSyncExternalStore } from "react";

import { allowConnectedEditing, answerQuit, documentEditPolicy, documentEditText } from "../ipc";
import { stopSignInsFor } from "../signInPages";
import type { Document, DocumentElsewhere } from "../types";
import type { DocumentSession } from "./session";

export type EditorShown =
  | { state: "closed" }
  /** `waitingFor` is set while Google's or Microsoft's page is open in the browser, which can take minutes. */
  | { state: "opening"; title: string; waitingFor?: DocumentElsewhere["home"] }
  /** PM may only read the account this one is in: the first Edit asks for more. */
  | { state: "asking"; title: string; home: DocumentElsewhere["home"]; doc: Document }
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
async function open(
  title: string,
  make: () => Promise<EditorShown>,
  waitingFor?: DocumentElsewhere["home"],
): Promise<void> {
  if (shown.state === "open" || shown.state === "opening") return;
  const mine = ++asked;
  show({ state: "opening", title, waitingFor });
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

/** Who has to let PM change the file. */
export const providerOf = (home: DocumentElsewhere["home"]): string =>
  home === "one_drive" ? "Microsoft" : "Google";

/** What the backend calls the sign-in that asks to change files there (`ask_for_it` in connected_edit.rs). */
export const editingSignIn = (home: DocumentElsewhere["home"]): string =>
  home === "one_drive" ? "OneDrive editing" : "Google Drive editing";

const openConnected = async (doc: Document): Promise<EditorShown> => {
  const connected = await import("./connected");
  return { state: "open", session: await connected.openConnected(doc) };
};

/** The yes to `asking`: the provider's own page opens in the browser, and the document after it. */
export function allowEditing(): Promise<void> {
  if (shown.state !== "asking") return Promise.resolve();
  const { doc, home } = shown;
  return open(
    doc.title,
    async () => {
      await allowConnectedEditing(doc.id);
      return openConnected(doc);
    },
    home,
  );
}

function editThere(doc: Document): Promise<void> {
  return open(doc.title, async () => {
    const { elsewhere, reason } = await documentEditPolicy(doc.id);
    if (!elsewhere) return { state: "failed", title: doc.title, message: reason };
    if (elsewhere.allowed) return openConnected(doc);
    return { state: "asking", title: doc.title, home: elsewhere.home, doc };
  });
}

export function editDocument(doc: Document): Promise<void> {
  if (doc.source_type === "index_only") return editThere(doc);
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

/** A new, empty document, to be filed in `project` ("" for Unsorted) unless that is changed. */
export function newDocument(project = ""): Promise<void> {
  return open("New document", async () => {
    const { DocumentSession } = await import("./session");
    return { state: "open", session: DocumentSession.blank(place(project)) };
  });
}

/** Closed while it waits for Google or Microsoft, the wait ends too: nothing is left asking. */
export function closeEditor(): void {
  asked++;
  if (shown.state === "opening" && shown.waitingFor)
    stopSignInsFor(editingSignIn(shown.waitingFor));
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
  if (session?.saving == null || session.permitting || waitingForSave) {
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
