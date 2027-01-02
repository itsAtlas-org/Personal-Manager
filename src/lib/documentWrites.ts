// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Documents the editor just wrote (#1135), for whatever is showing one: the Documents list, a project's
// files, the reader. The backend announces only arrivals that need reviewing (`documents://landed`); a
// save over a document, and a new one filed straight into a project, are known only to the caller, so
// the caller says so here with the row the write answered with.

import { useEffect, useRef } from "react";
import type { Document } from "./types";

/** `copyOf` is the document a new one was saved from, or null. */
type Heard = (doc: Document, copyOf: number | null) => void;

const listeners = new Set<Heard>();

export function announceWritten(doc: Document, copyOf: number | null = null): void {
  listeners.forEach((l) => l(doc, copyOf));
}

export function onDocumentWritten(fn: Heard): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** `onDocumentWritten` for a component: `fn` may be a new function at each render. */
export function useDocumentWrites(fn: Heard): void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => onDocumentWritten((doc, copyOf) => latest.current(doc, copyOf)), []);
}

const leaving = new Set<() => void>();

/** Documents may have left PM with the account they came from. Settings lies over a list that stays open. */
export function announceLeft(): void {
  leaving.forEach((l) => l());
}

export function onDocumentsLeft(fn: () => void): () => void {
  leaving.add(fn);
  return () => {
    leaving.delete(fn);
  };
}

/** `onDocumentsLeft` for a component: `fn` may be a new function at each render. */
export function useDocumentsLeft(fn: () => void): void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => onDocumentsLeft(() => latest.current()), []);
}

/** `list` with `doc` in it: in place of its old row, or first, where the newest go. */
export function withWritten(list: Document[], doc: Document): Document[] {
  return list.some((d) => d.id === doc.id)
    ? list.map((d) => (d.id === doc.id ? doc : d))
    : [doc, ...list];
}
