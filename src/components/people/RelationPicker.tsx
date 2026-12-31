// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "Relation to you" control (#1308), in the editor and the tick boxes' bar: a popover of
// checkboxes in groups, any of them at once, and a box for the user's own word. Ticked when everyone
// it acts on has the word, mixed when only some do.

import { useRef, useState } from "react";
import {
  RELATION_GROUPS,
  ownWords,
  relationCoverage,
  relationValue,
  relationWord,
} from "../../lib/relations";
import { foldName } from "../../lib/people";
import { Button, Input, Popover, intoPanel, outOfPanel } from "../ui";
import { say } from "../../kit/lib/words";

interface Props {
  /** The relations of each person it acts on: the one being edited, or those ticked. */
  targets: readonly (readonly string[])[];
  onToggle: (value: string, on: boolean) => void;
  buttonLabel: string;
  /** Inside a dialog. */
  withinDialog?: boolean;
}

export function RelationPicker({ targets, onToggle, buttonLabel, withinDialog }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  return (
    <Popover
      withinDialog={withinDialog}
      escapeClipping
      ariaLabel={say("Relation to you")}
      trigger={({ open, toggle }) => (
        <Button
          ref={button}
          variant="secondary"
          size="xs"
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
          <Panel targets={targets} onToggle={onToggle} />
        </div>
      )}
    </Popover>
  );
}

/** Its own component, so what was typed goes with the panel when it closes. */
function Panel({ targets, onToggle }: Pick<Props, "targets" | "onToggle">) {
  const [typed, setTyped] = useState("");
  const { all, some } = relationCoverage(targets);
  const own = ownWords(targets);
  const box = useRef<HTMLInputElement>(null);

  function add() {
    const value = relationValue(typed);
    if (value === "") return;
    setTyped("");
    // Add is off once the box is empty, and a button that goes off drops focus to the page.
    box.current?.focus();
    if (!all.has(foldName(value))) onToggle(value, true);
  }

  const group = (title: string, values: readonly string[]) => (
    <fieldset key={title} className="m-0 border-0 p-0">
      <legend className="px-2 py-0.5 text-xs font-semibold text-ink3">{title}</legend>
      {values.map((value) => {
        const key = foldName(value);
        return (
          <label
            key={value}
            className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-sm text-ink2 hover:bg-surface"
          >
            <input
              type="checkbox"
              className="shrink-0 accent-[var(--accent)]"
              checked={all.has(key)}
              ref={(el) => {
                if (el) el.indeterminate = some.has(key);
              }}
              onChange={() => {
                // Your own word leaves the list once nobody has it, and its tick box with it.
                if (all.has(key) && own.includes(value)) box.current?.focus();
                onToggle(value, !all.has(key));
              }}
            />
            <span className="min-w-0 break-words">{relationWord(value)}</span>
          </label>
        );
      })}
    </fieldset>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
        {RELATION_GROUPS.map((g) => group(g.title, g.values))}
        {own.length > 0 && group(say("Your own words"), own)}
      </div>
      <div className="flex items-center gap-2">
        <Input
          ref={box}
          aria-label={say("Other relation")}
          placeholder={say("Other…")}
          autoComplete="off"
          maxLength={60}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <Button variant="tertiary" size="xs" disabled={typed.trim() === ""} onClick={add}>
          {say("Add")}
        </Button>
      </div>
    </div>
  );
}
