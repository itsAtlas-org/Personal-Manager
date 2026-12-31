// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Find and replace, in a line above the document editor's buttons. The page (or the Markdown) shows where
// the words are; this says how many there are and goes from one to the next.

import { useEffect, useRef, useState } from "react";

import type { Query } from "../../lib/docEditor/find";
import { Button, IconButton, Input, VisuallyHidden } from "../ui";
import { say, sayAs } from "../../kit/lib/words";

interface Props {
  /** What to start with: the words that were selected. */
  words: string;
  /** How many there are, and which of them is selected (from 1; 0 for none). */
  count: number;
  nth: number;
  onQuery: (query: Query) => void;
  onGo: (dir: 1 | -1) => void;
  onReplace: (words: string, all: boolean) => void;
  onClose: () => void;
}

export function FindPanel({ words: first, count, nth, onQuery, onGo, onReplace, onClose }: Props) {
  const [query, setQuery] = useState<Query>({ words: first, matchCase: false });
  const [other, setOther] = useState("");
  const [replaced, setReplaced] = useState<number | null>(null);
  const field = useRef<HTMLInputElement>(null);

  const ask = useRef(onQuery);
  useEffect(() => {
    ask.current = onQuery;
  });
  useEffect(() => ask.current(query), [query]);
  useEffect(() => field.current?.select(), []);

  const change = (to: Partial<Query>) => {
    setReplaced(null);
    setQuery({ ...query, ...to });
  };
  const status =
    replaced != null
      ? say("{replaced} replaced", { replaced })
      : !query.words
        ? ""
        : count === 0
          ? say("Not found")
          : say("{x} of {count}", { x: nth || "–", count });

  return (
    <div
      role="search"
      aria-label={say("Find and replace")}
      data-help="document-editor-find"
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-5 py-2 text-sm text-ink3"
      onKeyDown={(e) => {
        // Escape closes this line, not the document.
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <Input
        ref={field}
        autoFocus
        aria-label={say("Find")}
        placeholder={say("Find")}
        style={{ width: "12rem", paddingBlock: "0.25rem" }}
        value={query.words}
        onChange={(e) => change({ words: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
            return;
          }
          e.preventDefault();
          onGo(e.shiftKey ? -1 : 1);
        }}
      />
      <span aria-hidden="true" className="min-w-16 whitespace-nowrap font-num text-xs">
        {status}
      </span>
      <VisuallyHidden role="status">{status}</VisuallyHidden>
      <IconButton label={say("Previous")} disabled={!count} onClick={() => onGo(-1)}>
        ↑
      </IconButton>
      <IconButton label={sayAs("the one after", "Next")} disabled={!count} onClick={() => onGo(1)}>
        ↓
      </IconButton>
      <label className="flex items-center gap-1.5 text-xs">
        <input
          type="checkbox"
          checked={query.matchCase}
          onChange={(e) => change({ matchCase: e.target.checked })}
        />
        {say("Match case")}
      </label>
      <Input
        aria-label={say("Replace with")}
        placeholder={say("Replace with")}
        style={{ width: "12rem", paddingBlock: "0.25rem" }}
        value={other}
        onChange={(e) => setOther(e.target.value)}
      />
      <Button
        variant="secondary"
        size="xs"
        disabled={!count}
        onClick={() => (nth ? onReplace(other, false) : onGo(1))}
      >
        {say("Replace")}
      </Button>
      <Button
        variant="secondary"
        size="xs"
        disabled={!count}
        onClick={() => {
          onReplace(other, true);
          setReplaced(count);
        }}
      >
        {say("Replace all")}
      </Button>
      <IconButton label={say("Close find and replace")} className="ml-auto" onClick={onClose}>
        ✕
      </IconButton>
    </div>
  );
}
