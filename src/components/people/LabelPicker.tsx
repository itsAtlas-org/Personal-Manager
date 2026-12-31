// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Label control (the selection bar's, and the open record's) and the dialog that names a label.
// The picker is a small popover of checkboxes, one per label, each drawn under the label it is under and
// by its own name: ticked when everyone it acts on carries it, mixed when only some do, and a tick or
// untick puts the label on all of them or takes it off all of them. Ticking one under another says which
// others came with it; unticking takes off that one alone. Typing searches whole names. "New label…"
// opens the same name dialog the right-click menu uses, which makes the label and puts it on the same
// people in one go. The same dialog also names a label with nobody on it yet (the filter list's "Add a
// label", a label's "New sublabel…") and renames one.

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { listed } from "../../lib/labelChangeWords";
import { errorWords, foldName, labelCoverage } from "../../lib/people";
import { labelIndent, labelRows, labelsAddedToo } from "../../lib/peopleLabels";
import type { PersonLabel, PersonLabelRef } from "../../lib/types";
import { Button, Callout, Dialog, Input, Popover, intoPanel, outOfPanel } from "../ui";
import { say } from "../../kit/lib/words";

interface PickerProps {
  labels: readonly PersonLabel[];
  /** The people the control acts on: all of the selection, or the one record. */
  targets: readonly { labels: readonly PersonLabelRef[] }[];
  onToggle: (labelId: number, on: boolean) => void;
  /** Ask for a new label's name, starting from what was typed in the search. */
  onNew: (typed: string) => void;
  /** The trigger's words; "Label" in the selection bar, "Add label" on a record. */
  buttonLabel?: string;
  /** Where the window or a scrolling column may cut the list off. In a record it stays with its button. */
  escapeClipping?: boolean;
}

export function LabelPicker({
  labels,
  targets,
  onToggle,
  onNew,
  buttonLabel = say("Label"),
  escapeClipping,
}: PickerProps) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  return (
    <Popover
      escapeClipping={escapeClipping}
      ariaLabel={say("Labels")}
      trigger={({ open, toggle }) => (
        <Button
          variant="secondary"
          size="xs"
          ref={button}
          aria-haspopup="true"
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(e) => {
            if (open) intoPanel(e, panel.current);
          }}
        >
          {buttonLabel}
        </Button>
      )}
      panelClassName="w-64 p-2"
    >
      {({ close }) => (
        <div ref={panel} onKeyDown={(e) => outOfPanel(e, panel.current, button.current, close)}>
          <PickerPanel
            labels={labels}
            targets={targets}
            onToggle={onToggle}
            onNew={(typed) => {
              // The pressed item goes with the panel, so focus returns to the button: the dialog gives it
              // back to whatever held it when it opened.
              close();
              button.current?.focus();
              onNew(typed);
            }}
          />
        </div>
      )}
    </Popover>
  );
}

/** Its own component, so what was typed and said goes with the panel when it closes. */
function PickerPanel({
  labels,
  targets,
  onToggle,
  onNew,
}: Omit<PickerProps, "buttonLabel" | "escapeClipping">) {
  const [typed, setTyped] = useState("");
  // The label just ticked, and those that were to come with it.
  const [ticked, setTicked] = useState<{ id: number; too: PersonLabel[] } | null>(null);
  const { all, some } = labelCoverage(targets);
  const search = foldName(typed);
  const searching = search !== "";
  const rows = labelRows(labels).filter(
    ({ label }) => !searching || foldName(label.name).includes(search),
  );
  // Said once they are on, not when they were asked for: a tick can fail.
  const came = ticked && all.has(ticked.id) ? ticked.too.filter((l) => all.has(l.id)) : [];

  function toggle(label: PersonLabel) {
    const on = !all.has(label.id);
    const too = on ? labelsAddedToo(labels, label.id).filter((l) => !all.has(l.id)) : [];
    setTicked(on ? { id: label.id, too } : null);
    onToggle(label.id, on);
  }

  return (
    <div className="flex flex-col gap-1">
      {labels.length === 0 ? (
        <p className="px-2 py-1 text-xs text-ink3">
          {say("No labels yet. Make the first one below.")}
        </p>
      ) : (
        <Input
          type="search"
          aria-label={say("Search labels")}
          placeholder={say("Search labels")}
          autoComplete="off"
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      )}
      {labels.length > 0 && rows.length === 0 && (
        <p className="px-2 py-1 text-xs text-ink3">{say("No label matches.")}</p>
      )}
      <div className="max-h-64 overflow-y-auto">
        {rows.map(({ label, depth }) => (
          <label
            key={label.id}
            title={label.name}
            style={searching ? undefined : { marginInlineStart: labelIndent(depth) }}
            className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-sm text-ink2 hover:bg-surface"
          >
            <input
              type="checkbox"
              aria-label={label.name}
              className="shrink-0 accent-[var(--accent)]"
              checked={all.has(label.id)}
              ref={(el) => {
                if (el) el.indeterminate = some.has(label.id);
              }}
              onChange={() => toggle(label)}
            />
            {/* Found by its whole name, a label is shown by it: those it is under may not be listed. */}
            <span className={searching ? "min-w-0 break-words" : "min-w-0 truncate"}>
              {searching ? label.name : label.short}
            </span>
          </label>
        ))}
      </div>
      <p aria-live="polite" className="break-words px-2 text-xs text-ink3 empty:hidden">
        {came.length > 0
          ? say("Also added to {listed}.", { listed: listed(came.map((l) => l.name)) })
          : ""}
      </p>
      <Button
        variant="tertiary"
        size="xs"
        className="mt-1 self-start"
        onClick={() => onNew(typed.trim())}
      >
        {say("New label…")}
      </Button>
    </div>
  );
}

interface DialogProps {
  /** How many people the new label goes on; 0 for a label that starts with nobody. */
  count: number;
  /** What a new label's name starts as. */
  initial?: string;
  /** The label the new one goes under. */
  under?: PersonLabel;
  /** A label's current name (its own, for one under another): the dialog renames it instead of making
   *  one. */
  renaming?: string;
  /** What the name typed so far does besides naming the label, in a quiet line under the box. */
  hint?: (name: string) => string | null;
  /** Before a name is used: what else it would change, which is said and asked about once more, with the
   *  button that says yes; null for nothing. Rejects with words for the person when the name can't be
   *  used. */
  check?: (name: string) => Promise<{ words: string[]; button: string } | null>;
  /** Make the label (or find the one that already has the name) and put it on them, or rename it.
   *  Rejects with words for the person when it can't. */
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}

export function LabelNameDialog({
  count,
  initial = "",
  under,
  renaming,
  hint,
  check,
  onSubmit,
  onClose,
}: DialogProps) {
  const [name, setName] = useState(renaming ?? initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What else this name would change. The next press goes ahead; another name is checked afresh.
  const [also, setAlso] = useState<{ words: string[]; button: string } | null>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const inputId = useId();
  const quiet = hint?.(name.trim()) ?? null;

  // The button was disabled while PM looked, which drops its focus.
  useEffect(() => {
    if (also) submitButton.current?.focus();
  }, [also]);

  /** Enter held down is a single answer: the menu's own may still be down as this opens. */
  function ignoreRepeat(e: KeyboardEvent) {
    if (e.key === "Enter" && e.repeat) e.preventDefault();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const more = check && !also ? await check(clean) : null;
      if (more) {
        setAlso(more);
        setBusy(false);
        return;
      }
      await onSubmit(clean);
      onClose();
    } catch (err) {
      setAlso(null);
      setError(
        errorWords(
          err,
          renaming !== undefined
            ? say("PM couldn't rename that label. Try again.")
            : say("PM couldn't make that label. Try again."),
        ),
      );
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={
        renaming !== undefined
          ? say("Rename label")
          : under
            ? say("New label under {name}", { name: under.name })
            : say("New label")
      }
      helpId="people-labels"
      subtitle={
        renaming !== undefined
          ? say("Everyone who has it keeps it under the new name.")
          : count === 0
            ? say("It starts with nobody on it.")
            : count > 1
              ? say("It goes on the {count} people selected.", { count })
              : say("It goes on this person.")
      }
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={busy}>
            {say("Cancel")}
          </Button>
          <Button
            ref={submitButton}
            type="submit"
            form={formId}
            disabled={busy || name.trim() === ""}
            onKeyDown={ignoreRepeat}
          >
            {renaming === undefined ? say("Add label") : (also?.button ?? say("Rename"))}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="mt-4 flex flex-col gap-2">
        <label htmlFor={inputId} className="text-xs text-ink3">
          {say("Label name")}
        </label>
        <Input
          id={inputId}
          value={name}
          maxLength={80}
          autoFocus
          // Not while PM looks: what it says is about this name.
          readOnly={busy}
          onKeyDown={ignoreRepeat}
          onChange={(e) => {
            setName(e.target.value);
            setAlso(null);
            setError(null);
          }}
        />
        {quiet && <p className="break-words text-xs text-ink3">{quiet}</p>}
        {also && (
          <Callout tone="info" size="sm" body="ink" live className="break-words">
            {also.words.join(" ")}
          </Callout>
        )}
        {error && (
          <Callout tone="danger" size="sm" className="break-words">
            {error}
          </Callout>
        )}
      </form>
    </Dialog>
  );
}
