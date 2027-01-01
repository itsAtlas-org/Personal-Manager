// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Teach tab's tag section (#580, #579): manage the tags you have, and re-tag the library.
//
// It sits in Teach because Teach is already where you correct how PM understands your things —
// merging a project variant so it stops recurring is the same act on a different noun.
//
// Three things live here, in the order you'd want them:
//
//   1. YOUR TAGS — every free-form label with its document count, × to remove it everywhere, and
//      click-to-rename. Plus the "these look like the same tag" nudge that folds `tax` into `taxes`.
//   2. THE RE-TAG PASS — propose a vocabulary for the whole library, EDIT it, then label from it.
//      The vocabulary is the one decision the pass turns on and it is forty words, so reviewing it
//      costs seconds; reviewing the consequences of a bad one means reading every proposal.
//   3. THE PROPOSALS — old tags against new, per document, nothing written until accepted.
//
// Every write here is bulk and irreversible (a tag rewrite touches the vault), which is why the
// destructive actions confirm and the pass stages rather than applies.

import { useCallback, useEffect, useState } from "react";
import {
  applyRetagVocabulary,
  commitRetag,
  deleteTag,
  discardTagProposals,
  listTagProposals,
  listTags,
  onRetagProgress,
  proposeRetagVocabulary,
  renameTag,
  retagScope,
  retagStatus,
} from "../lib/ipc";
import { findSimilarTags } from "../lib/tagSimilarity";
import type { RetagJobState, RetagScope, TagProposalRow, TagSummary } from "../lib/types";
import { Button, Card, Dialog, Explain, Input, SectionLabel, cn } from "./ui";
import { CHIP_INPUT } from "./ui/chipInput";
import { IngestProgress } from "./IngestProgress";
import { RunHint } from "./mods/TickRow";
import { keepUnmarked, useTickRun } from "../kit/lib/useTickRun";
import { say, sayCount, sayCountWith, sayWith } from "../kit/lib/words";

export function TeachTags() {
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [scope, setScope] = useState<RetagScope | null>(null);
  const [rows, setRows] = useState<TagProposalRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The proposed vocabulary, once a pass has been asked for. `null` = no pass in flight. It is
  // EDITABLE — this is the state the user is being asked to approve, not a readout.
  const [vocabulary, setVocabulary] = useState<string[] | null>(null);
  const [draftTag, setDraftTag] = useState("");
  const [proposing, setProposing] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // When the pass began, so a bar reopened mid-run counts from the true start rather than from
  // whenever this tab happened to mount.
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // What the last finished pass came to. Without it a pass that changed nothing is completely
  // silent after the bar goes: the proposals list is simply empty, which looks identical to a pass
  // that never ran. Restored on mount, so it also answers the user who was on another tab.
  const [lastChanged, setLastChanged] = useState<number | null>(null);

  // Documents excluded from the accept. Everything staged is in by default: the pass was asked for
  // wholesale, so opting out is the exception.
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const tickRun = useTickRun(
    rows.map((r) => r.document_id),
    (ids, on) =>
      setExcluded((prev) => {
        const next = new Set(prev);
        for (const id of ids)
          if (on) next.delete(id);
          else next.add(id);
        return next;
      }),
  );
  const [renaming, setRenaming] = useState<{ from: string; value: string } | null>(null);
  const [deleting, setDeleting] = useState<TagSummary | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, s, r] = await Promise.all([listTags(), retagScope(), listTagProposals()]);
      setTags(t.filter((x) => x.kind !== "project"));
      setScope(s);
      setRows(r);
      setExcluded(new Set());
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Adopt whatever the backend says is happening. Shared by the mount restore and by `finished`,
  // so a pass that ends while this tab is away lands in exactly the same state as one watched
  // throughout.
  const adopt = useCallback((s: RetagJobState) => {
    setProposing(s.running && s.phase === "vocabulary");
    setLabelling(s.running && s.phase === "labelling");
    setStartedAt(s.started_at_ms);
    setProgress(s.total != null && s.running ? { done: s.processed, total: s.total } : null);
    setLastChanged(s.last_changed);
    // The vocabulary is the billed output of phase one. Leaving the tab while that model call ran
    // used to throw it away entirely; it is restored here whether or not a pass is still running.
    if (s.vocabulary.length > 0) setVocabulary((v) => v ?? s.vocabulary);
  }, []);

  // A re-tag pass runs detached from this view, so switching tabs unmounts us while the work — and
  // the billing — carries on. Restore whatever is in flight from the backend snapshot, then follow
  // the global event for the rest. This is DocumentsView's rebuild restore, transcribed: the
  // pattern is the one the ingest side already proves.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    retagStatus()
      .then((s) => {
        if (cancelled) return;
        adopt(s);
      })
      .catch(() => {});

    void onRetagProgress((ev) => {
      if (ev.type === "vocabulary") setVocabulary((v) => v ?? ev.tags);
      else if (ev.type === "progress") setProgress({ done: ev.done, total: ev.total });
      else if (ev.type === "finished") {
        setLastChanged(ev.changed);
        void load();
      } else if (ev.type === "ended") {
        // The pass may have been started by a mount that is long gone, so this listener — not the
        // starter's `finally` — is what releases the UI. It has to be THIS event and not
        // `finished`: the vocabulary phase never sends one, and neither does a pass that failed,
        // which is how a tab that returned mid-phase used to end up shimmering forever with every
        // control disabled.
        if (ev.phase === "vocabulary") setProposing(false);
        else setLabelling(false);
        setProgress(null);
        setStartedAt(null);
        if (ev.error) setError(ev.error);
        void load();
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [adopt, load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function propose() {
    setError(null);
    setProposing(true);
    setRows([]);
    try {
      setVocabulary(await proposeRetagVocabulary());
    } catch (e) {
      setError(String(e));
    } finally {
      setProposing(false);
    }
  }

  async function label() {
    if (!vocabulary || vocabulary.length === 0) return;
    setError(null);
    setLabelling(true);
    setProgress(null);
    try {
      // No callback: progress arrives on the global `retag://progress` subscription below, which
      // survives this component unmounting. The starter deliberately does NOT also clear progress
      // in a `finally` — this promise resolves when the command returns, and the listener is the
      // thing that knows when the PASS is done.
      await applyRetagVocabulary(vocabulary);
      await load();
    } catch (e) {
      setError(String(e));
      setLabelling(false);
      setProgress(null);
    }
  }

  async function accept() {
    const ids = rows.map((r) => r.document_id).filter((id) => !excluded.has(id));
    if (ids.length === 0) return;
    await run(async () => {
      await commitRetag(ids);
      setVocabulary(null);
    });
  }

  function addDraftTag() {
    const name = draftTag.trim().toLowerCase();
    setDraftTag("");
    if (!name || !vocabulary) return;
    if (vocabulary.some((t) => t.toLowerCase() === name)) return;
    setVocabulary([...vocabulary, name]);
  }

  const similar = findSimilarTags(tags);
  const accepting = rows.length - excluded.size;
  const working = busy || proposing || labelling;

  return (
    <section className="mt-8 border-t border-rule pt-5" data-help="teach-tags">
      <div className="flex items-center gap-1 pb-2">
        <h2 className="pm-h2">{say("Tags")}</h2>
        <Explain title={say("What are tags for?")}>
          <p>{say("Tags are your own labels. They are useful when they group things together.")}</p>
          <p>
            {say(
              "A tag that only ever lands on one file does nothing. Remove it or fold it into one that fits.",
            )}
          </p>
          <p>{say("Press a tag to rename it everywhere.")}</p>
        </Explain>
      </div>

      {error && (
        <p className="mb-3 text-sm text-st-due" role="alert">
          {error}
        </p>
      )}

      {/* ---------------------------------------------------------------- your tags */}
      <div>
        {tags.length === 0 ? (
          <p className="text-sm text-ink3">
            {say("No tags yet. They arrive as PM files your documents.")}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <span
                key={t.name}
                className="group inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-2 py-0.5 text-xs text-ink3"
              >
                <button
                  type="button"
                  onClick={() => setRenaming({ from: t.name, value: t.name })}
                  disabled={working}
                  className="hover:text-ink disabled:opacity-50"
                  title={say('Rename "{name}" everywhere', { name: t.name })}
                >
                  {t.name}
                </button>
                <span className="text-ink3">{t.documents}</span>
                <button
                  type="button"
                  onClick={() => setDeleting(t)}
                  disabled={working}
                  // Persistently visible with hit padding, not a hover-revealed glyph: TeachView's
                  // alias chips learned that the hard way.
                  className="-mr-0.5 px-1 text-ink3 transition hover:text-ink disabled:opacity-50"
                  aria-label={say("Remove the tag {name} from every document", { name: t.name })}
                  title={say('Remove "{name}" from every document', { name: t.name })}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {similar.length > 0 && (
          <div className="mt-4">
            <p className="pb-1.5 text-xs text-ink3">{say("These look like the same tag")}</p>
            <ul className="flex flex-col gap-1.5">
              {similar.map(([keep, fold]) => (
                <li key={`${keep.name}-${fold.name}`} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-ink3">
                    <span className="text-ink">{fold.name}</span>
                    <span className="text-ink3"> → </span>
                    <span className="text-ink">{keep.name}</span>
                  </span>
                  <Button
                    variant="tertiary"
                    disabled={working}
                    onClick={() => void run(() => renameTag(fold.name, keep.name))}
                  >
                    {say("Fold")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* ---------------------------------------------------------------- the pass */}
      <div className="mt-6">
        <div className="flex items-center gap-1">
          <SectionLabel as="h3">{say("Re-tag everything")}</SectionLabel>
          <Explain title={say("How does re-tagging work?")}>
            <p>{say("PM reads your whole library and suggests one list of tags that suits it.")}</p>
            <p>{say("You edit the list. PM then labels every document from your version.")}</p>
            <p>{say("Nothing changes until you accept it.")}</p>
          </Explain>
        </div>
        <p className="mt-0.5 text-sm text-ink3">
          {say("Projects and importance are never touched.")}
        </p>

        {scope != null && scope.documents > 0 && (
          <p className="mt-2 font-num text-xs text-ink2">
            {sayCount(scope.documents, "{n} document", "{n} documents")} ·{" "}
            {sayCount(scope.calls, "about {n} model call", "about {n} model calls")}
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void propose()} disabled={working}>
            {vocabulary ? say("Suggest again") : say("Suggest tags")}
          </Button>
        </div>

        {/* Both phases report through the same component the rest of PM uses, so they tier by
            Depth for free: shimmer at minimal, bar + "36 of 165" at standard, + a percentage and
            an elapsed timer at power. It also carries role="progressbar" and an accessible name.

            This replaces two non-surfaces. Choosing a vocabulary swapped the BUTTON's own label to
            "Reading your library…" while disabling it — so the operation's only status lived on a
            disabled control: unreachable by keyboard, unannounced by a screen reader, and drawn at
            roughly 1.4:1. Labelling had a bare "36 / 165" span and no bar at all. */}
        {proposing && (
          <div className="mt-3">
            {/* One model call over sampled titles — nothing countable, so `total={null}` shimmers
                rather than pinning a bar at zero. */}
            <IngestProgress
              processed={0}
              total={null}
              startedAt={startedAt ?? undefined}
              label={say("Reading your library")}
            />
            <p className="mt-1 text-xs text-ink3">
              {say(
                "Choosing one vocabulary with your whole library in view — usually a few seconds. This keeps going if you leave the tab.",
              )}
            </p>
          </div>
        )}
        {labelling && (
          <div className="mt-3">
            <IngestProgress
              processed={progress?.done ?? 0}
              total={progress?.total ?? null}
              startedAt={startedAt ?? undefined}
              label={say("Labelling your library")}
            />
            <p className="mt-1 text-xs text-ink3">
              {say(
                "This keeps going if you leave the tab — come back any time to see where it has got to.",
              )}
            </p>
          </div>
        )}
        {/* The outcome, once the bar has gone. A pass that proposes no changes is otherwise
            completely silent — an empty proposals list looks exactly like a pass that never ran,
            which is a poor answer after a billed run. Restored from the snapshot, so it reaches
            the user who spent the pass on another tab. */}
        {lastChanged != null && !proposing && !labelling && (
          <p className="mt-3 text-sm text-ink3" role="status">
            {lastChanged === 0
              ? say(
                  "Re-tag finished — every document already had the tags this pass would give it, so there is nothing to review.",
                )
              : sayCount(
                  lastChanged,
                  "Re-tag finished — {n} document to review below.",
                  "Re-tag finished — {n} documents to review below.",
                )}
          </p>
        )}

        {vocabulary && (
          <div className="mt-4">
            <p className="pb-1.5 text-xs text-ink3">
              {sayCount(
                vocabulary.length,
                "{n} tag — remove any you don't want, add any you know you need, then label.",
                "{n} tags — remove any you don't want, add any you know you need, then label.",
              )}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {vocabulary.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-accent-soft px-2 py-0.5 text-xs text-accent-text"
                >
                  {t}
                  <button
                    type="button"
                    onClick={() => setVocabulary(vocabulary.filter((x) => x !== t))}
                    disabled={working}
                    className="-mr-0.5 px-1 opacity-70 transition hover:opacity-100 disabled:opacity-40"
                    aria-label={say("Drop {t} from the vocabulary", { t })}
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                value={draftTag}
                onChange={(e) => setDraftTag(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addDraftTag();
                  }
                }}
                onBlur={addDraftTag}
                disabled={working}
                aria-label={say("Add a tag to the vocabulary")}
                placeholder={say("add a tag…")}
                className={cn("w-32", CHIP_INPUT)}
              />
            </div>
            <div className="mt-3">
              <Button onClick={() => void label()} disabled={working || vocabulary.length === 0}>
                {labelling
                  ? say("Labelling…")
                  : say("Label my library from these {n}", { n: vocabulary.length })}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* ---------------------------------------------------------------- the proposals */}
      {/* Hidden while a pass runs, and that is a data guard rather than tidiness: `retag_assign`
          OPENS by clearing every staged proposal, so this block would be offering irreversible bulk
          vault writes over a set that is half-replaced and still moving. Before the pass survived a
          tab switch this was hard to reach; now that it does, it is one tab switch away. The
          backend's `retag_busy` single-flight is the other half of the same guard. */}
      {rows.length > 0 && !proposing && !labelling && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
            <h3 className="text-sm font-semibold text-ink">
              {sayCount(rows.length, "{n} document would change", "{n} documents would change")}
            </h3>
            <div className="flex gap-2">
              <Button
                variant="tertiary"
                onClick={() => void run(() => discardTagProposals())}
                disabled={working}
              >
                {say("Discard")}
              </Button>
              <Button onClick={() => void accept()} disabled={working || accepting === 0}>
                {busy ? say("Applying…") : say("Apply {accepting}", { accepting })}
              </Button>
            </div>
          </div>

          <RunHint of={rows.length} />
          <ul className="flex flex-col gap-2">
            {rows.map((r) => {
              const off = excluded.has(r.document_id);
              return (
                <li key={r.document_id}>
                  <Card className={`px-4 py-2.5 ${off ? "border-dashed" : ""}`}>
                    <label
                      onMouseDown={keepUnmarked}
                      className="flex cursor-pointer items-start gap-3"
                    >
                      <input
                        type="checkbox"
                        checked={!off}
                        onChange={(e) => tickRun.tick(e, r.document_id, e.target.checked)}
                        className="mt-1 shrink-0"
                        aria-label={say("Apply the new tags for {title}", { title: r.title })}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink2" title={r.title}>
                          {r.title}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5">
                          <TagList tags={r.current_tags} muted />
                          <span className="text-ink3">→</span>
                          <TagList tags={r.proposed_tags} />
                        </span>
                      </span>
                    </label>
                  </Card>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Both confirmations name the scale, because both rewrite vault files with no undo. */}
      {/* The body stays inside the `deleting &&` guard rather than being hoisted into the shell:
          every line of it reads the row being removed, and `open` alone would not narrow it. */}
      <Dialog
        open={deleting != null}
        onClose={() => (busy ? undefined : setDeleting(null))}
        title={say("Remove this tag?")}
      >
        {deleting && (
          <>
            <p className="mt-2 text-sm leading-relaxed text-ink3">
              {sayCountWith(
                deleting.documents,
                "<span>{name}</span> comes off {n} document, in your vault as well as here. Nothing else about them changes, and no files are deleted — but this can't be undone.",
                "<span>{name}</span> comes off {n} documents, in your vault as well as here. Nothing else about them changes, and no files are deleted — but this can't be undone.",
                { span: (c) => <span className="text-ink">{c}</span>, name: deleting.name },
              )}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="tertiary" onClick={() => setDeleting(null)} disabled={busy}>
                {say("Cancel")}
              </Button>
              <Button
                onClick={() => {
                  const name = deleting.name;
                  setDeleting(null);
                  void run(() => deleteTag(name));
                }}
                disabled={busy}
              >
                {say("Remove it")}
              </Button>
            </div>
          </>
        )}
      </Dialog>

      <Dialog
        open={renaming != null}
        onClose={() => (busy ? undefined : setRenaming(null))}
        title={say("Rename this tag")}
      >
        {renaming && (
          <>
            <p className="mt-2 text-sm leading-relaxed text-ink3">
              {sayWith(
                "Changes <span>{from}</span> on every document that carries it. If the new name is already a tag, the two are folded into one.",
                { span: (c) => <span className="text-ink">{c}</span>, from: renaming.from },
              )}
            </p>
            <Input
              value={renaming.value}
              onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
              aria-label={say("New tag name")}
              className="mt-3"
              autoFocus
            />
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="tertiary" onClick={() => setRenaming(null)} disabled={busy}>
                {say("Cancel")}
              </Button>
              <Button
                onClick={() => {
                  const { from, value } = renaming;
                  const next = value.trim().toLowerCase();
                  setRenaming(null);
                  if (!next || next === from.toLowerCase()) return;
                  void run(() => renameTag(from, next));
                }}
                disabled={busy}
              >
                {say("Rename")}
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </section>
  );
}

/** One side of the before/after. An empty side says so in words — a blank gap would read as a
 *  rendering failure rather than as "this document ends up with no tags", which is a real and
 *  often correct outcome for a one-off label the new vocabulary has nothing for. */
function TagList({ tags, muted }: { tags: string[]; muted?: boolean }) {
  if (tags.length === 0) {
    return <span className="text-xs italic text-ink3">{say("no tags")}</span>;
  }
  return (
    <>
      {tags.map((t) => (
        <span
          key={t}
          className={`rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs ${
            muted ? "text-ink3 line-through" : "bg-accent-soft text-accent-text"
          }`}
        >
          {t}
        </span>
      ))}
    </>
  );
}
