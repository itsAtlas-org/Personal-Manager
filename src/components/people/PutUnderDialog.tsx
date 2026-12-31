// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Put under…" from a label's menu: which label to put it under, or the top level to take it out. Each
// choice is looked at before it can be confirmed, so what else would be renamed, or the name that is
// already taken, is on screen first (`previewLabelChange`). The keyboard's way to what a drag does.

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { alsoRenamedWords, clashWords } from "../../lib/labelChangeWords";
import { previewLabelChange } from "../../lib/ipc";
import { errorWords, foldName } from "../../lib/people";
import { labelsToGoUnder } from "../../lib/peopleLabels";
import type { ContactsAccount, LabelChangePreview, PersonLabel } from "../../lib/types";
import { Button, Callout, Dialog, Input } from "../ui";
import { say } from "../../kit/lib/words";

interface Props {
  label: PersonLabel;
  labels: readonly PersonLabel[];
  /** The accounts linked now; null until they are read. */
  linked: readonly ContactsAccount[] | null;
  /** Put it there. Rejects with words for the person when it can't. */
  onSubmit: (parentId: number | null, preview: LabelChangePreview) => Promise<void>;
  onClose: () => void;
}

export function PutUnderDialog({ label, labels, linked, onSubmit, onClose }: Props) {
  const name = useId();
  const [typed, setTyped] = useState("");
  // Undefined until something is picked; null is the top level.
  const [parentId, setParentId] = useState<number | null>();
  const [preview, setPreview] = useState<LabelChangePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Enter was pressed on this choice before it had been looked at.
  const entered = useRef(false);
  const options = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPreview(null);
    setProblem(null);
    if (parentId === undefined) return;
    let live = true;
    previewLabelChange(label.id, { kind: "move", parent_id: parentId })
      .then((p) => {
        if (!live) return;
        const go = entered.current;
        entered.current = false;
        if (p.clash !== null) return setProblem(clashWords(p.clash));
        setPreview(p);
        // What else it renames is read first: that takes another Enter.
        if (go && alsoRenamedWords(p, linked).length === 0) void submit(parentId, p);
      })
      .catch((err: unknown) => {
        if (!live) return;
        entered.current = false;
        setProblem(errorWords(err));
      });
    return () => {
      live = false;
    };
    // Looked at as it is picked: the accounts, or the dialog's own handlers, changing asks nothing anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label.id, parentId]);

  const search = foldName(typed);
  const places: { id: number | null; words: string }[] = [
    ...(label.parent_id === null ? [] : [{ id: null, words: say("Top level") }]),
    ...labelsToGoUnder(labels, label.id).map((l) => ({ id: l.id, words: l.name })),
  ].filter((p) => p.id === null || p.id === parentId || foldName(p.words).includes(search));
  const words = preview ? alsoRenamedWords(preview, linked) : [];

  async function submit(to: number | null | undefined, looked: LabelChangePreview | null) {
    if (to === undefined || !looked || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSubmit(to, looked);
      onClose();
    } catch (err) {
      setProblem(errorWords(err));
      setBusy(false);
    }
  }

  /** Enter picks a choice and goes ahead with it: the one it is pressed on, or, from the search box, the one
   *  picked already, as the button does, else the only one that matches. With several to choose from it goes
   *  to the first. */
  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    // One held down is a single answer: the menu's own Enter may still be down as this opens.
    if (e.repeat || busy) return;
    const at = e.target as HTMLInputElement;
    const found = places.filter((p) => p.id !== null && foldName(p.words).includes(search));
    const to =
      at.type === "radio"
        ? places[Number(at.dataset.place)]?.id
        : parentId !== undefined && (preview || !problem)
          ? parentId
          : search !== "" && found.length === 1
            ? found[0].id
            : undefined;
    if (to === undefined) {
      const first = found[0] && places.indexOf(found[0]);
      options.current?.querySelector<HTMLElement>(`[data-place="${first}"]`)?.focus();
    } else if (to !== parentId || (!preview && !problem)) {
      entered.current = true;
      setParentId(to);
    } else void submit(to, preview);
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={say("Put {name} under…", { name: label.name })}
      helpId="people-labels"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={busy}>
            {say("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit(parentId, preview)}
            disabled={busy || !preview}
          >
            {parentId === null ? say("Take it out") : say("Put it there")}
          </Button>
        </>
      }
    >
      <Input
        type="search"
        aria-label={say("Search labels")}
        placeholder={say("Search labels")}
        autoComplete="off"
        autoFocus
        className="mt-3"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div
        ref={options}
        role="radiogroup"
        aria-label={say("Where to put it")}
        className="mt-2 max-h-64 overflow-y-auto text-sm text-ink2"
        onKeyDown={onKeyDown}
      >
        {places.map((p, i) => (
          <label
            key={p.id ?? "top"}
            className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1 hover:bg-surface"
          >
            <input
              type="radio"
              name={name}
              className="mt-1 shrink-0 accent-[var(--accent)]"
              data-place={i}
              checked={parentId === p.id}
              // Not disabled while it is being put there: that would drop the focus it has.
              onChange={() => {
                entered.current = false;
                if (!busy) setParentId(p.id);
              }}
            />
            <span className="min-w-0 break-words">{p.words}</span>
          </label>
        ))}
        {!places.some((p) => p.id !== null) && (
          <p className="px-2 py-1 text-xs text-ink3">{say("No label matches.")}</p>
        )}
      </div>
      {words.length > 0 && (
        <Callout tone="info" size="sm" body="ink" live className="mt-3 break-words">
          {words.join(" ")}
        </Callout>
      )}
      {problem && (
        <Callout tone="danger" size="sm" className="mt-3 break-words">
          {problem}
        </Callout>
      )}
    </Dialog>
  );
}
