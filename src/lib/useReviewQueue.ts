// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The files that wait for a yes, for the Documents tab: its "To review" view (`ReviewQueue`), and the
// rows of its other views. What waits is read off the tab's own list (`reviewed` false), never fetched
// beside it, so the two can't disagree about a file that landed, was renamed or was deleted.
//
// Three things about a file that waits, in the order they win (`seedReviewEdit`): what the user typed,
// what the model suggested, what the document says itself. The first two live outside React, for the
// session: leaving the tab loses neither, and no file is paid for twice (`reviewProposals`).

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { backgroundAiReady } from "./aiGate";
import { onDocumentWritten, useDocumentWrites } from "./documentWrites";
import { rankImportance } from "./importance";
import {
  aiProviderStatus,
  cachedProposals,
  commitReview,
  proposeMetadata,
  undoReview,
} from "./ipc";
import { readReviewAiEnabled, writeReviewAiEnabled } from "./reviewPrefs";
import {
  currentProposalRun,
  proposalCache,
  proposalsPending,
  pruneProposalCache,
  publishProposal,
  seedReviewEdit,
  subscribeToProposalRun,
  subscribeToProposals,
  withProposalRun,
  type ReviewEdit,
} from "./reviewProposals";
import type { Document, FiledDocument, MetadataProposal, ReviewDecision } from "./types";
import { say, sayCount } from "../kit/lib/words";
import { storedProjectName, UNSORTED } from "./projectName";

/** What the user changed on a file that waits. */
const editCache = new Map<number, ReviewEdit>();

const sameEdit = (a: ReviewEdit, b: ReviewEdit): boolean =>
  a.project === b.project &&
  a.importance === b.importance &&
  a.tags.join("\n") === b.tags.join("\n");

// New text: what was suggested from the old one goes, as the backend's own copy has, whether or not
// the tab is open. What the user typed stays, unless it is the suggestion again.
onDocumentWritten(({ id }) => {
  const proposal = proposalCache.get(id);
  const edit = editCache.get(id);
  if (proposal && edit && sameEdit(edit, proposal)) editCache.delete(id);
  proposalCache.delete(id);
});

/** `project` when it is one, not nothing and not Unsorted. */
export function realProject(project: string): string | null {
  const name = storedProjectName(project);
  return name && name.toLowerCase() !== "unsorted" ? name : null;
}

/** A stable, connector-unique key for a document's parent folder: `source_type` tells apart a folder id
 *  two connectors might share. Null when it has no folder (a vault, chat or photo document). */
function folderKeyOf(d: Document): string | null {
  return d.source_parent_folder_id ? `${d.source_type}:${d.source_parent_folder_id}` : null;
}

export interface ReviewQueue {
  waiting: Document[];
  /** The ones to look at, most important first, and those suggested as low importance. By the
   *  SUGGESTED importance, so picking another on a row doesn't move it from under the pointer. */
  main: Document[];
  low: Document[];
  /** What approving `doc` now would file it as. */
  valueOf: (doc: Document) => ReviewEdit;
  proposalOf: (id: number) => MetadataProposal | undefined;
  change: (doc: Document, patch: Partial<ReviewEdit>) => void;
  /** Its suggestion is still coming. It can be approved as soon as ITS suggestion is here, not when
   *  the whole run ends. */
  awaiting: (id: number) => boolean;
  filing: ReadonlySet<number>;
  /** Suggestion work is outstanding, whoever asked for it. */
  busy: boolean;
  /** The files a press on Approve all files: not those still awaiting a suggestion. */
  approvable: Document[];
  /** File these as shown; with `project`, all in that one, each keeping its own tags and importance. */
  approve: (docs: readonly Document[], project?: string) => Promise<void>;
  /** The other waiting files of `doc`'s folder that could be filed with it. */
  siblingsOf: (doc: Document) => Document[];
  aiEnabled: boolean;
  /** Suggestions are on but couldn't run: why, in plain words. */
  aiError: string | null;
  enableAi: () => void;
  /** Throw away every suggestion and hand edit, and ask again. */
  suggestAgain: () => Promise<void>;
}

interface Options {
  documents: Document[];
  setDocuments: Dispatch<SetStateAction<Document[]>>;
  /** `documents` has been read. */
  loaded: boolean;
  /** The "To review" view is open. Only then is a missing suggestion asked for: it may cost money. */
  open: boolean;
  onError: (message: string | null) => void;
  /** Files were filed. `undo` puts them back. */
  onFiled: (filed: FiledDocument[], undo: () => Promise<void>) => void;
  /** The number that waits changed. */
  onChanged: () => void;
}

export function useReviewQueue(options: Options): ReviewQueue {
  const { documents, loaded, open } = options;
  const latest = useRef(options);
  latest.current = options;
  // The two caches live outside React; this says that one of them changed.
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [proposing, setProposing] = useState(false);
  // Whether a run nobody here started is outstanding: an arrival batch, or the sweep after a sync.
  const [bgProposing, setBgProposing] = useState(proposalsPending);
  const filingNow = useRef<ReadonlySet<number>>(new Set());
  const [filing, setFiling] = useState<ReadonlySet<number>>(filingNow.current);
  const [aiEnabled, setAiEnabled] = useState(readReviewAiEnabled);
  const [aiError, setAiError] = useState<string | null>(null);
  // Bumped on each run and when the tab goes, so an older run can't write state.
  const runRef = useRef(0);
  useEffect(() => () => void runRef.current++, []);

  // Filing a row before its suggestion lands files the document's blank values and takes it out of the
  // queue for good, so Approve waits for suggestions whoever asked for them.
  useEffect(() => {
    // Read again on (re)subscribe: a change in StrictMode's gap would otherwise be missed, which
    // looks like a button that sticks at random.
    setBgProposing(proposalsPending());
    return subscribeToProposalRun(setBgProposing);
  }, []);
  useEffect(() => subscribeToProposals(bump), []);
  useDocumentWrites(bump);

  const waiting = useMemo(() => documents.filter((d) => !d.reviewed), [documents]);
  const busy = proposing || bgProposing;
  const awaiting = (id: number) => busy && !proposalCache.has(id);
  const valueOf = (doc: Document) =>
    seedReviewEdit(editCache.get(doc.id), proposalCache.get(doc.id), doc);

  // What the model already said comes back from the store, so opening PM again never pays for it twice.
  // One that is here already is newer.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let here = true;
    cachedProposals()
      .then((cached) => {
        if (!here) return;
        for (const { document_id, proposal } of cached) {
          if (!proposalCache.has(document_id)) proposalCache.set(document_id, proposal);
        }
        setRestored(true);
      })
      .catch((e) => here && latest.current.onError(String(e)));
    return () => {
      here = false;
    };
  }, []);

  const ready = loaded && restored;
  useEffect(() => {
    if (!ready) return;
    const now = latest.current.documents.filter((d) => !d.reviewed);
    const ids = new Set(now.map((d) => d.id));
    pruneProposalCache(ids);
    for (const id of [...editCache.keys()]) if (!ids.has(id)) editCache.delete(id);
    if (!open) return;
    // Settings may have changed it meanwhile.
    const enabled = readReviewAiEnabled();
    setAiEnabled(enabled);
    if (enabled) void runProposals(now.map((d) => d.id));
    // Once for each visit, not again for each file that lands: those are asked about as they arrive.
  }, [ready, open]);

  async function runProposals(all: number[]) {
    const ids = all.filter((id) => !proposalCache.has(id));
    if (ids.length === 0) return;
    const myRun = ++runRef.current;
    setProposing(true);
    setAiError(null);
    try {
      // Waits for a run already going rather than starting a second beside it (#513). Either way the
      // suggestions arrive through the subscription above.
      await withProposalRun(async () => {
        const missing = ids.filter((id) => !proposalCache.has(id));
        if (missing.length === 0) return;
        const status = await aiProviderStatus();
        if (runRef.current !== myRun) return;
        if (!backgroundAiReady(status)) {
          setAiError(say("no AI model is set up for background work yet"));
          return;
        }
        await proposeMetadata((event) => {
          // Not gated on `runRef`: this suggestion is paid for, so it is kept whoever is still here.
          if (event.type === "proposed") publishProposal(event.document_id, event.proposal);
        }, missing);
      });
    } catch (e) {
      if (runRef.current === myRun) setAiError(String(e));
    } finally {
      if (runRef.current === myRun) setProposing(false);
    }
  }

  function enableAi() {
    writeReviewAiEnabled(true);
    setAiEnabled(true);
    void runProposals(waiting.map((d) => d.id));
  }

  async function suggestAgain() {
    // A run already going would keep writing into what is thrown away here.
    await currentProposalRun();
    const ids = latest.current.documents.filter((d) => !d.reviewed).map((d) => d.id);
    for (const id of ids) {
      proposalCache.delete(id);
      editCache.delete(id);
    }
    bump();
    await runProposals(ids);
  }

  function change(doc: Document, patch: Partial<ReviewEdit>) {
    editCache.set(doc.id, { ...valueOf(doc), ...patch });
    bump();
  }

  function decisionFor(doc: Document, project?: string): ReviewDecision {
    const edit = valueOf(doc);
    // With no suggestion the values it is compared with are the document's own, and `had_proposal`
    // says so: there is no difference to learn from.
    const proposal = proposalCache.get(doc.id);
    const from = proposal ?? doc;
    return {
      document_id: doc.id,
      project: project ?? (storedProjectName(edit.project) || UNSORTED),
      tags: edit.tags,
      importance: edit.importance,
      proposed_project: from.project,
      proposed_tags: from.tags,
      proposed_importance: from.importance,
      had_proposal: !!proposal,
    };
  }

  function setFilingNow(change: (now: Set<number>) => void) {
    const next = new Set(filingNow.current);
    change(next);
    filingNow.current = next;
    setFiling(next);
  }

  async function approve(docs: readonly Document[], project?: string) {
    if (docs.length === 0 || docs.some((d) => awaiting(d.id) || filingNow.current.has(d.id)))
      return;
    const ids = docs.map((d) => d.id);
    setFilingNow((now) => ids.forEach((id) => now.add(id)));
    latest.current.onError(null);
    try {
      const filed = await commitReview(docs.map((d) => decisionFor(d, project)));
      const kept = ids.map((id) => [id, proposalCache.get(id), editCache.get(id)] as const);
      for (const id of ids) {
        proposalCache.delete(id);
        editCache.delete(id);
      }
      const now = new Map(filed.map((f) => [f.document_id, f.after]));
      latest.current.setDocuments((all) =>
        all.map((d) => (ids.includes(d.id) ? { ...d, ...now.get(d.id), reviewed: true } : d)),
      );
      latest.current.onChanged();
      latest.current.onFiled(filed, () => putBack(filed, kept));
    } catch (e) {
      latest.current.onError(String(e));
    } finally {
      setFilingNow((now) => ids.forEach((id) => now.delete(id)));
    }
  }

  async function putBack(
    filed: FiledDocument[],
    kept: readonly (readonly [number, MetadataProposal | undefined, ReviewEdit | undefined])[],
  ) {
    latest.current.onError(null);
    try {
      const back = new Set(await undoReview(filed));
      for (const [id, proposal, edit] of kept) {
        if (!back.has(id)) continue;
        if (proposal) proposalCache.set(id, proposal);
        if (edit) editCache.set(id, edit);
      }
      const before = new Map(filed.map((f) => [f.document_id, f.before]));
      latest.current.setDocuments((all) =>
        all.map((d) => (back.has(d.id) ? { ...d, ...before.get(d.id), reviewed: false } : d)),
      );
      latest.current.onChanged();
      const left = filed.length - back.size;
      if (left > 0) {
        latest.current.onError(
          sayCount(
            left,
            "One file was changed since, so PM left it as it is.",
            "{n} files were changed since, so PM left them as they are.",
          ),
        );
      }
    } catch (e) {
      latest.current.onError(String(e));
    }
  }

  const approvable = useMemo(
    () => waiting.filter((d) => !busy || proposalCache.has(d.id)),
    // `version`: the caches are read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [waiting, busy, version],
  );

  const { main, low } = useMemo(() => {
    const suggested = (d: Document) => (proposalCache.get(d.id) ?? d).importance;
    const main = waiting.filter((d) => suggested(d) !== "low");
    main.sort(
      (a, b) =>
        rankImportance(suggested(b)) - rankImportance(suggested(a)) ||
        a.title.localeCompare(b.title),
    );
    return { main, low: waiting.filter((d) => suggested(d) === "low") };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, version]);

  const folders = useMemo(() => {
    const map = new Map<string, Document[]>();
    for (const d of waiting) {
      const key = folderKeyOf(d);
      if (!key) continue;
      const files = map.get(key);
      if (files) files.push(d);
      else map.set(key, [d]);
    }
    return map;
  }, [waiting]);
  const siblingsOf = (doc: Document) =>
    (folders.get(folderKeyOf(doc) ?? "") ?? []).filter((d) => d.id !== doc.id && !awaiting(d.id));

  return {
    waiting,
    main,
    low,
    valueOf,
    proposalOf: useCallback((id) => proposalCache.get(id), []),
    change,
    awaiting,
    filing,
    busy,
    approvable,
    approve,
    siblingsOf,
    aiEnabled,
    aiError,
    enableAi,
    suggestAgain,
  };
}
