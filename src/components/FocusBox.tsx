// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus box: one line, typed in plain words. It is on the Focus tab and under the briefing in the
// always-on-top window (PopoverRoot), which is why it stands on its own: that window doesn't load the
// app, so this file may only bring along what the window has already (PM's own commands and the shared
// controls). It opens nothing itself. Where a question or a project goes is its host's to say.

import { useEffect, useState, type ReactNode } from "react";
import { addPreference, resolveFlag, routeFocusInput } from "../lib/ipc";
import type { FocusRoute } from "../lib/types";
import { formatDateOnly } from "../lib/format";
import { Button, Input } from "./ui";

interface Draft {
  text: string;
  pending: FocusRoute | null;
  note: string | null;
}

const EMPTY: Draft = { text: "", pending: null, note: null };

// The in-progress text and any staged suggestion (a pending confirm / a note) must outlive a tab switch:
// the whole Focus view unmounts, so component-local state would be dropped. Remembered until the window
// reloads, so a suggestion you haven't acted on is still there when you come back. Each window has its
// own: two half-typed lines are two lines.
let cachedFocusBox: Draft = EMPTY;

/** The polymorphic focus box (board card 9, decisions 6–7). One typed line is classified by a
 *  background router and placed: mark a visible flag done (a deliberate user assertion — confirmed here
 *  before it commits, so nothing is ever crossed off without a vouch), capture a durable preference,
 *  ask a flag-grounded question (routed to a fresh chat), or edit a project. No pre-scoping click —
 *  natural language picks the target from the visible flag set.
 *
 *  `onAsk` and `onOpenProject` may say how it went: the box waits for a promise, keeps the line when it
 *  is refused and shows why. */
export function FocusBox({
  onAsk,
  onOpenProject,
  onResolved,
  className = "",
  compact = false,
}: {
  onAsk: (text: string) => void | Promise<void>;
  onOpenProject: (project: string) => void | Promise<void>;
  onResolved: () => void;
  className?: string;
  /** For a narrow window: a shorter hint, and a question's buttons under it, not beside it. */
  compact?: boolean;
}) {
  // Seed from the module cache so a suggestion survives leaving and returning to the tab (see
  // cachedFocusBox). `busy` is transient and deliberately not cached.
  const [text, setText] = useState(cachedFocusBox.text);
  const [busy, setBusy] = useState(false);
  // A proposed write awaiting the user's one-tap confirm. Resolve/prefer are the only writes, and both
  // pass through here — so a flag only leaves the set on an explicit vouch (HITL-confirm, decision 5).
  const [pending, setPending] = useState<FocusRoute | null>(cachedFocusBox.pending);
  const [note, setNote] = useState<string | null>(cachedFocusBox.note);

  // Mirror the staged suggestion into the module cache on every change, so it's restored on remount.
  useEffect(() => {
    cachedFocusBox = { text, pending, note };
  }, [text, pending, note]);

  /** The line has gone where it was meant to. The cache by hand as well: on the Focus tab, handing it
   *  over takes this box off the page, and the effect above never runs again to empty it. */
  function clear() {
    setText("");
    cachedFocusBox = EMPTY;
  }

  async function submit() {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setNote(null);
    setPending(null);
    try {
      const route = await routeFocusInput(trimmed);
      switch (route.kind) {
        case "resolve":
        case "prefer":
          setPending(route); // stage it — the confirm strip below commits it
          break;
        case "ask":
          await onAsk(route.text); // a fresh, flag-grounded chat
          clear();
          break;
        case "edit":
          if (route.project) {
            await onOpenProject(route.project); // the project's view
            clear();
          } else {
            setNote("Open the project to edit its milestones.");
          }
          break;
        case "unclear":
          setNote("Not sure what to do with that — try rephrasing, or ask it as a question.");
          break;
      }
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPending() {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.kind === "resolve") {
        await resolveFlag(pending.flag_id);
        setNote(`Marked done: ${pending.label}`);
        onResolved(); // regenerate the briefing so the resolved flag drops out of it
      } else if (pending.kind === "prefer") {
        const { scope, entity_id, condition, value, ends_on } = pending.draft;
        await addPreference(scope, entity_id, condition, value, ends_on);
        setNote("Saved — PM will keep that in mind.");
      }
      setPending(null);
      setText("");
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`pm-box ${className}`} data-help="focus-box">
      <div className="pm-box-field flex items-center gap-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          disabled={busy}
          aria-label="Tell PM what changed, or ask"
          placeholder={
            compact
              ? "Mark done, or ask…"
              : "Mark something done, set a reminder preference, or ask…"
          }
          data-help="focus-box-input"
        />
        <Button variant="secondary" onClick={submit} disabled={busy || !text.trim()}>
          {busy ? "…" : "Go"}
        </Button>
      </div>

      {pending?.kind === "resolve" && (
        <ConfirmRow
          prompt={
            <>
              Mark <span className="font-medium text-ink2">{pending.label}</span> as done?
            </>
          }
          confirmLabel="Mark done"
          onConfirm={confirmPending}
          onCancel={() => setPending(null)}
          busy={busy}
          compact={compact}
        />
      )}
      {pending?.kind === "prefer" && (
        <ConfirmRow
          prompt={
            <>
              Remember: <span className="font-medium text-ink2">“{pending.draft.value}”</span>
              {pending.draft.project_name ? ` · for ${pending.draft.project_name}` : ""}
              {pending.draft.condition ? ` · when ${pending.draft.condition}` : ""}
              {pending.draft.ends_on ? ` · until ${formatDateOnly(pending.draft.ends_on)}` : ""}
            </>
          }
          confirmLabel="Save"
          onConfirm={confirmPending}
          onCancel={() => setPending(null)}
          busy={busy}
          compact={compact}
        />
      )}
      {note && !pending && (
        <p role="status" className="mt-2 text-sm text-ink2 [overflow-wrap:anywhere]">
          {note}
        </p>
      )}
    </div>
  );
}

/** A one-tap confirm strip for a proposed write (resolve/prefer) staged by the focus box. */
function ConfirmRow({
  prompt,
  confirmLabel,
  onConfirm,
  onCancel,
  busy,
  compact,
}: {
  prompt: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
  compact: boolean;
}) {
  return (
    <div
      className={`mt-2 flex text-sm text-ink3 ${
        compact ? "flex-col gap-2" : "items-center justify-between gap-3"
      }`}
    >
      <span
        // In the briefing window at its smallest, a long title gives way to the two answers under it.
        className={`min-w-0 [overflow-wrap:anywhere] ${
          compact ? "[@media(max-height:16rem)]:line-clamp-2" : ""
        }`}
      >
        {prompt}
      </span>
      <span className="flex shrink-0 gap-2">
        <Button variant="primary" size="sm" onClick={onConfirm} disabled={busy}>
          {confirmLabel}
        </Button>
        <Button variant="tertiary" size="sm" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </span>
    </div>
  );
}
