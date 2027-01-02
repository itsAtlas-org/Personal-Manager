// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// In-chat "Retrieval explain" (card 7H): the transparency panel from Developer mode, shown right under
// the chat composer. It shows which chunks a query retrieves and how they scored, and exposes the one
// lever that matters — the retrieval depth `k`, the size of the candidate POOL the reranker sees (not a
// display count). Dragging the slider PREVIEWS a pool live; a distinct "Use this depth" button is the
// only thing that commits it (no silent, one-drag change). Why PM doesn't find something is a question for the
// Focus box, which searches for it and says what to change (`retrieval_diag.rs`).
//
// Gated by `devMode` (card #395): a retrieval inspector belongs with the other Developer-mode surfaces,
// so it appears only when the Developer-mode toggle is on and is invisible otherwise. The component owns
// that gate, so both chat surfaces (global + project) mount it unconditionally.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DevRetrievalExplain, Message } from "../lib/types";
import { getSettings, retrievalExplain, setRetrievalK } from "../lib/ipc";
import { useDevMode } from "../lib/capabilities";
import { RetrievalScoreTable } from "./RetrievalScoreTable";
import { Button, Popover, SectionInfo } from "./ui";
import { say, sayWith } from "../kit/lib/words";

/** The depth bounds mirror the backend clamp (`db::RETRIEVAL_K_{MIN,MAX}`). */
const K_MIN = 1;
const K_MAX = 50;

interface Props {
  messages: Message[];
  /** Project scope for a project-scoped chat; omitted for the global chat. Passed straight to the
   *  retriever so the panel explains exactly what a real turn in this surface would retrieve. */
  project?: string;
  /** The chat this panel sits under. A live turn skips this chat's own in-window turns (the model
   *  already has them verbatim), so without it the panel would explain a wider pool than the answer. */
  conversationId?: number;
}

export function RetrievalExplainPanel({ messages, project, conversationId }: Props) {
  const { devMode } = useDevMode();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The persisted retrieval depth (what a real chat turn uses); null until loaded. `k` is the slider
  // value — a preview until committed back to `savedK` via "Use this depth".
  const [savedK, setSavedK] = useState<number | null>(null);
  const [k, setK] = useState(6);
  const [explain, setExplain] = useState<DevRetrievalExplain | null>(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);

  // Default the query to the user's most recent turn, so opening the panel explains the retrieval
  // behind the answer they're looking at.
  const lastUserQuery = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") return messages[i].content;
    }
    return "";
  }, [messages]);

  const runExplain = useCallback(
    (q: string, depth: number) => {
      const text = q.trim();
      if (!text) {
        setExplain(null);
        return;
      }
      setRunning(true);
      setErr(null);
      retrievalExplain(text, project, depth, conversationId)
        .then((res) => {
          setExplain(res);
        })
        .catch((e) => {
          setExplain(null);
          setErr(String(e));
        })
        .finally(() => setRunning(false));
    },
    [project, conversationId],
  );

  // Load the persisted depth the first time the panel opens; seed the slider from it.
  useEffect(() => {
    if (!open || savedK != null) return;
    getSettings()
      .then((s) => {
        setSavedK(s.retrieval_k);
        setK(s.retrieval_k);
      })
      .catch(() => {
        setSavedK(6);
        setK(6);
      });
  }, [open, savedK]);

  // Seed the query box with the last user turn once, when the panel opens.
  useEffect(() => {
    if (open && !query && lastUserQuery) setQuery(lastUserQuery);
  }, [open, query, lastUserQuery]);

  // Live preview: re-run the explain (debounced) whenever the depth slider moves — and once on open,
  // when `savedK` first lands. The query is read from a ref so moving the slider doesn't couple to
  // keystrokes; editing the query re-runs explicitly via the form submit instead.
  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    if (!open || savedK == null) return;
    const q = queryRef.current.trim();
    if (!q) return;
    const t = window.setTimeout(() => runExplain(q, k), 300);
    return () => window.clearTimeout(t);
  }, [k, open, savedK, runExplain]);

  const commitDepth = useCallback(() => {
    setCommitting(true);
    setErr(null);
    setRetrievalK(k)
      .then(() => setSavedK(k))
      .catch((e) => setErr(String(e)))
      .finally(() => setCommitting(false));
  }, [k]);

  if (!devMode) return null;

  const dirty = savedK != null && k !== savedK;

  return (
    <Popover
      side="top"
      align="right"
      open={open}
      onOpenChange={setOpen}
      ariaLabel={say("Explain retrieval")}
      panelClassName="w-[min(92vw,34rem)] max-h-[60vh] overflow-y-auto"
      trigger={({ open: isOpen, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          data-help="chat-retrieval-explain"
          title={say("See which notes this chat retrieved and tune how deep it searches")}
          className="flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-ink4 px-2 py-1 text-xs text-ink3 hover:text-ink2"
          style={isOpen ? { color: "var(--ink2)" } : undefined}
        >
          <span aria-hidden="true">🔍</span>
          <span>{say("Explain")}</span>
        </button>
      )}
    >
      <div className="p-2">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            runExplain(query, k);
          }}
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={say("Query to explain…")}
            className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-2 py-1 text-sm text-ink"
          />
          <Button type="submit" variant="secondary" disabled={running || !query.trim()}>
            {running ? say("Running…") : say("Explain")}
          </Button>
        </form>

        {/* The depth lever. The explainer makes legible that k widens the reranker's pool — it is
              NOT "show me more results". */}
        <div className="mt-3 rounded-[var(--radius-sm)] border border-border bg-surface p-3">
          <div className="flex items-center gap-3">
            <label className="flex flex-1 items-center gap-2 text-xs text-ink3">
              {say("Depth (k)")}
              <input
                type="range"
                min={K_MIN}
                max={K_MAX}
                value={k}
                onChange={(e) => setK(Number(e.target.value))}
                className="flex-1 accent-[var(--accent)]"
                aria-label={say("Retrieval depth (candidate pool size)")}
              />
              <span className="w-6 text-right font-num text-ink">{k}</span>
            </label>
            <Button
              variant="primary"
              onClick={commitDepth}
              disabled={!dirty || committing}
              title={
                dirty
                  ? say("Make this the depth every chat searches at")
                  : say("This is already your retrieval depth")
              }
            >
              {committing ? say("Saving…") : say("Use this depth")}
            </Button>
          </div>
          <p className="mt-2 text-xs text-ink3">
            {savedK != null && !dirty
              ? dirty
                ? say(
                    "Depth is how many notes get weighed, not how many results you see. Your saved depth is {savedK}. Previewing — not saved yet.",
                    { savedK },
                  )
                : say(
                    "Depth is how many notes get weighed, not how many results you see. Your saved depth is {savedK}.",
                    { savedK },
                  )
              : dirty
                ? say(
                    "Depth is how many notes get weighed, not how many results you see. Previewing — not saved yet.",
                  )
                : say("Depth is how many notes get weighed, not how many results you see.")}
          </p>
          <SectionInfo title={say("What does depth change?")}>
            <p>
              {sayWith(
                "Depth is the size of the candidate <i>pool</i> the reranker gets to weigh. Widen it and a note that ranked just below the cut can finally reach the reranker. A note beyond it never does, however relevant it is.",
                { i: (c) => <em>{c}</em> },
              )}
            </p>
          </SectionInfo>
        </div>

        {err && <p className="mt-2 text-xs text-[var(--st-due)]">{err}</p>}

        {explain && (
          <div className="mt-3">
            <p className="font-mono text-[0.6875rem] text-ink3">
              {explain.reranking_enabled
                ? explain.reranked
                  ? say("{embedderLabel} · rerank on (applied: yes) · k={k}", {
                      embedderLabel: explain.embedder_label,
                      k: explain.k,
                    })
                  : say("{embedderLabel} · rerank on (applied: no) · k={k}", {
                      embedderLabel: explain.embedder_label,
                      k: explain.k,
                    })
                : say("{embedderLabel} · rerank off · k={k}", {
                    embedderLabel: explain.embedder_label,
                    k: explain.k,
                  })}
            </p>
            {explain.rows.length === 0 ? (
              <p className="mt-2 text-xs text-ink3">
                {say("No candidates — nothing indexed matched this query.")}
              </p>
            ) : (
              <RetrievalScoreTable rows={explain.rows} />
            )}
          </div>
        )}

        <p className="mt-3 border-t border-rule pt-3 text-xs text-ink3">
          {say("Not finding what you expect? Ask on Focus why PM doesn't find it.")}
        </p>
      </div>
    </Popover>
  );
}
