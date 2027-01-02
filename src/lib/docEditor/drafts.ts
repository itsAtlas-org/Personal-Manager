// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is typed in the document editor is written down before it is saved (#1137): a moment after the last
// key, and at once when the document is closed or PM quits. So nothing typed is lost, and nobody has to
// be asked about it. It is a draft, not the document: everything else in PM goes on with what was saved.
//
// Where a draft can't be written (the vault is changing, say) `keepTyped` says so, and then the person is
// asked before the text goes (shown.ts). Nothing here may import the editor itself, as there.

import { useEffect, useSyncExternalStore } from "react";

import { forgetDocumentDraft, keepDocumentDraft, listDocumentDrafts } from "../ipc";
import type { DocumentDraftListed } from "../types";
import type { DocumentSession } from "./session";

/** After the last key, and at the most after the first. A long text that takes its time to be written out
 *  is given more: `BREATHE` times as long as that took. */
const WAIT = 800;
const MOST = 5_000;
const BREATHE = 20;
/** Until it is tried again, when it couldn't be written. */
const AGAIN = 5_000;

/** What of a session is in its draft. Compared by identity: a page is another object once it is changed. */
type Kept = readonly unknown[];

interface Keeper {
  /** The vault the document was opened in. */
  store: string | null;
  kept: Kept | null;
  /** When the first key was that isn't written down yet. */
  since: number | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** How long the last one took to write out. */
  took: number;
  /** One thing at a time reaches the disk, in the order it was asked. */
  queue: Promise<unknown>;
  /** Thrown away, or the vault is going: nothing of it is written any more. */
  over: boolean;
}

let keepers = new WeakMap<DocumentSession, Keeper>();
let store: string | null = null;
let listed: readonly DocumentDraftListed[] = [];
const listeners = new Set<() => void>();

function setListed(next: readonly DocumentDraftListed[]): void {
  listed = next;
  listeners.forEach((l) => l());
}

const drafts = (): readonly DocumentDraftListed[] => listed;

/** Read what there is. False when it can't be: then nothing can be kept either. */
export async function loadDrafts(): Promise<boolean> {
  try {
    const got = await listDocumentDrafts();
    store = got.store;
    setListed(got.drafts);
    return true;
  } catch {
    store = null;
    return false;
  }
}

/** Every text that was typed and not saved, the last one first. */
export function useDrafts(): readonly DocumentDraftListed[] {
  useEffect(() => void loadDrafts(), []);
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, drafts);
}

export const draftOf = (docId: number): DocumentDraftListed | undefined =>
  listed.find((d) => d.document_id === docId);

const stateOf = (s: DocumentSession): Kept => [
  s.rich?.state.doc ?? s.plain,
  s.typedTitle,
  s.project,
  s.id,
  s.mark,
];

const same = (a: Kept | null, b: Kept): boolean => !!a && b.every((v, i) => v === a[i]);

function keeperOf(session: DocumentSession): Keeper {
  let keeper = keepers.get(session);
  if (!keeper) {
    keeper = {
      store,
      kept: null,
      since: null,
      timer: undefined,
      took: 0,
      queue: Promise.resolve(),
      over: false,
    };
    keepers.set(session, keeper);
  }
  return keeper;
}

/** A session was given the text of its draft, so that is written down already. */
export function resumed(session: DocumentSession): void {
  keeperOf(session).kept = stateOf(session);
}

/** Look at a session that has changed: what was typed is written down soon, and a draft whose text is saved
 *  by now goes. */
export function lookAt(session: DocumentSession): void {
  const keeper = keeperOf(session);
  if (keeper.over) return;
  if (!session.dirty()) {
    // While a save is on its way nothing is known to be saved yet.
    if (keeper.kept && session.saving == null) void forget(session);
    clearTimeout(keeper.timer);
    keeper.since = null;
    return;
  }
  if (same(keeper.kept, stateOf(session))) return;
  const now = Date.now();
  keeper.since ??= now;
  const pause = Math.max(WAIT, keeper.took * BREATHE);
  const latest = keeper.since + Math.max(MOST, pause);
  later(session, keeper, Math.max(0, Math.min(pause, latest - now)));
}

function later(session: DocumentSession, keeper: Keeper, wait: number): void {
  clearTimeout(keeper.timer);
  keeper.timer = setTimeout(() => void keep(session), wait);
}

/** Write down what a session has now. Whether it is on disk. */
function keep(session: DocumentSession): Promise<boolean> {
  const keeper = keeperOf(session);
  clearTimeout(keeper.timer);
  const run = async (): Promise<boolean> => {
    if (keeper.over) return false;
    const state = stateOf(session);
    if (same(keeper.kept, state) || !session.dirty()) return true;
    keeper.store ??= store ?? ((await loadDrafts()) ? store : null);
    try {
      if (!keeper.store) throw new Error("no vault");
      const began = performance.now();
      const draft = session.draft();
      keeper.took = performance.now() - began;
      await keepDocumentDraft(keeper.store, draft);
      keeper.kept = state;
      keeper.since = null;
      const { id, document_id, title } = draft;
      const row = { id, document_id, title, typed_at: new Date().toISOString() };
      setListed([row, ...listed.filter((d) => d.id !== id)]);
      return true;
    } catch {
      if (!keeper.over) later(session, keeper, AGAIN);
      return false;
    }
  };
  const done = keeper.queue.then(run);
  keeper.queue = done;
  return done;
}

/** Whether what a session has now is on disk. */
export const isKept = (session: DocumentSession): boolean =>
  same(keeperOf(session).kept, stateOf(session));

/** Write down all of it now. False when some of it isn't on disk after that. */
export async function keepTyped(sessions: readonly DocumentSession[]): Promise<boolean> {
  const kept = await Promise.all(sessions.map(keep));
  return kept.every(Boolean);
}

/** The draft of a session is done with. */
function forget(session: DocumentSession): Promise<void> {
  const keeper = keeperOf(session);
  clearTimeout(keeper.timer);
  keeper.kept = null;
  keeper.since = null;
  const gone = keeper.queue.then(() => forgetDraft(session.draftId));
  keeper.queue = gone;
  return gone;
}

/** One that no document is open for: saved as it is already, or thrown away in the list. */
export async function forgetDraft(id: string): Promise<void> {
  try {
    await forgetDocumentDraft(id);
    setListed(listed.filter((d) => d.id !== id));
  } catch {
    // It stays in the list, where it can be thrown away.
  }
}

/** The person threw away what they typed. */
export function throwAway(session: DocumentSession): void {
  void forget(session);
  keeperOf(session).over = true;
}

/** Write nothing of what is open any more: the vault it belongs to is being erased. */
export function letGo(sessions: readonly DocumentSession[]): void {
  for (const session of sessions) {
    const keeper = keeperOf(session);
    keeper.over = true;
    clearTimeout(keeper.timer);
  }
  setListed([]);
}

/** For tests: nothing was ever typed. */
export function resetDrafts(): void {
  keepers = new WeakMap();
  store = null;
  setListed([]);
}
