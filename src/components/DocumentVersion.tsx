// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "This document was replaced by that one" (#1452): the line in the reader where a document is marked as
// an old version and the mark is taken off, the question behind it, and the badge the lists show.
//
// Marking is not a delete and never asks twice: the old version stays searchable, ranks lower, and says
// what it is. The mark comes off where it was put on.

import { useEffect, useId, useState } from "react";
import { announceWritten } from "../lib/documentWrites";
import { listDocuments, setDocumentReplacedBy } from "../lib/ipc";
import type { Document } from "../lib/types";
import { Button, Callout, Dialog, Input } from "./ui";
import { say } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

/** How many documents the question lists at once; typing narrows them. */
const SHOWN = 30;

/** Beside an old version's title, wherever documents are listed. */
export function OldVersionBadge({ newer }: { newer: string }) {
  return (
    <span
      data-help="document-old-version"
      className="shrink-0 rounded-full border border-border bg-surface px-1.5 py-0.5 text-[0.6875rem] font-medium text-ink3"
      title={say("Replaced by “{newer}”", { newer })}
    >
      {say("Old version")}
    </span>
  );
}

/** The documents that can be the newer one: any but this one, and no chats. The likeliest first, those
 *  whose title shares the most words with this one's. */
export function newerCandidates(doc: Document, all: Document[], typed: string): Document[] {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const wanted = [...words(typed)];
  const own = words(doc.title);
  const shared = (d: Document) => [...words(d.title)].filter((w) => own.has(w)).length;
  return all
    .filter((d) => d.id !== doc.id && d.source_type !== "chat")
    .filter((d) => wanted.every((w) => d.title.toLowerCase().includes(w)))
    .map((d) => ({ d, n: shared(d) }))
    .sort((a, b) => b.n - a.n)
    .map(({ d }) => d);
}

export function DocumentVersion({
  doc,
  onOpen,
}: {
  doc: Document;
  /** Open another document in the reader. */
  onOpen?: (id: number) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (doc.source_type === "chat") return null;

  async function takeOff() {
    setBusy(true);
    setError(null);
    try {
      announceWritten(await setDocumentReplacedBy(doc.id, null));
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const newer = doc.newer_version;
  return (
    <div className="mt-1 text-xs" data-help="document-old-version">
      {newer ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-ink2">
          <span>
            {say("Old version, replaced by")}{" "}
            <button
              type="button"
              onClick={() => onOpen?.(newer.id)}
              className="text-accent-text hover:brightness-110"
            >
              {newer.title}
            </button>
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void takeOff()}
            className="text-ink3 hover:text-ink disabled:opacity-50"
          >
            {say("Not an old version")}
          </button>
        </p>
      ) : (
        <button
          type="button"
          onClick={() => setAsking(true)}
          className="text-accent-text hover:brightness-110"
        >
          {say("Replaced by a newer document…")}
        </button>
      )}
      {error && (
        <Callout as="p" className="mt-1">
          {error}
        </Callout>
      )}
      {asking && <NewerVersionDialog doc={doc} onClose={() => setAsking(false)} />}
    </div>
  );
}

export function NewerVersionDialog({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const [all, setAll] = useState<Document[] | null>(null);
  const [typed, setTyped] = useState("");
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const group = useId();

  useEffect(() => {
    let live = true;
    listDocuments()
      .then((docs) => live && setAll(docs))
      .catch((e: unknown) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, []);

  const found = newerCandidates(doc, all ?? [], typed);
  const shown = found.slice(0, SHOWN);
  // What typing has hidden is not what the button should mark.
  const picked = shown.find((d) => d.id === chosen);

  async function mark() {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      announceWritten(await setDocumentReplacedBy(doc.id, picked.id));
      onClose();
    } catch (e: unknown) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={say("Which document replaced this one?")}
      className="w-full max-w-lg"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" disabled={busy || !picked} onClick={() => void mark()}>
            {say("Mark as old version")}
          </Button>
        </>
      }
    >
      <p className="mt-2 text-sm text-ink2">
        {say(
          "PM keeps “{title}” and still finds it, but prefers the newer one in search and answers.",
          { title: doc.title },
        )}
      </p>
      <Input
        className="mt-3 w-full"
        aria-label={say("Find the newer document")}
        placeholder={say("Find the newer document")}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
      />
      <div
        role="radiogroup"
        aria-label={say("Newer document")}
        className="mt-2 max-h-64 overflow-y-auto rounded-[var(--radius-sm)] border border-border"
      >
        {shown.map((d) => (
          <label
            key={d.id}
            className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm text-ink hover:bg-surface"
          >
            <input
              type="radio"
              name={group}
              checked={chosen === d.id}
              onChange={() => setChosen(d.id)}
            />
            <span className="min-w-0 flex-1 truncate" title={d.title}>
              {d.title}
            </span>
            <span className="shrink-0 text-xs text-ink3">{projectName(d.project)}</span>
          </label>
        ))}
        {all != null && shown.length === 0 && (
          <p className="px-3 py-2 text-sm text-ink3">{say("No document with that name.")}</p>
        )}
      </div>
      {found.length > SHOWN && (
        <p className="mt-1 text-xs text-ink3">
          {say("{x} more. Type part of the name to find one.", { x: found.length - SHOWN })}
        </p>
      )}
      {error && (
        <Callout as="p" size="md" className="mt-3">
          {error}
        </Callout>
      )}
    </Dialog>
  );
}
