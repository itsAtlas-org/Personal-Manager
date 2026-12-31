// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A line of an event that finds a contact at "@": "Concert with @sa" lists who matches, and picking one
// writes their plain name in the text (it goes to the calendar, where guests can read it) and hands the
// contact to the editor (`onPick`), which keeps the link in PM. Somebody typed without an "@" is only text.
//
// The first match is ready, so Enter or Tab picks it. While the list is up, Enter never saves the event and
// Escape closes the list alone; with nobody to offer, both keys are the editor's as before.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { mentionAt, putName } from "../../../lib/eventPeople";
import { searchPeople } from "../../../lib/ipc";
import { secondaryLine } from "../../../lib/people";
import type { PersonRow } from "../../../lib/types";
import { Input } from "../../ui";
import { say } from "../../../kit/lib/words";

const ROWS_MOST = 6;
const PAUSE_MS = 120;

interface Props extends Omit<ComponentProps<typeof Input>, "value" | "onChange" | "ref"> {
  value: string;
  onChange: (text: string) => void;
  /** Somebody was picked; their name is in the text already (`onChange`, just before). */
  onPick: (person: PersonRow) => void;
  boxRef?: RefObject<HTMLInputElement | null>;
  /** "@" is only a character while this is false. */
  finds?: boolean;
}

export function MentionInput({
  value,
  onChange,
  onPick,
  boxRef,
  finds = true,
  onKeyDown,
  disabled,
  ...rest
}: Props) {
  const own = useRef<HTMLInputElement>(null);
  const box = boxRef ?? own;
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;
  // Where the caret is while a name may be being typed; null when it isn't, or the list was closed.
  const [caret, setCaret] = useState<number | null>(null);
  const mention = caret === null || disabled || !finds ? null : mentionAt(value, caret);
  const query = mention ? mention.query.trimEnd() : null;
  const [answer, setAnswer] = useState<{ asked: string; rows: readonly PersonRow[] } | null>(null);
  const [active, setActive] = useState(0);
  // Enter came before the answer did: the first match is picked when it does.
  const pickNext = useRef(false);
  const caretNext = useRef<number | null>(null);

  // Nobody matched what was typed so far, so nobody matches more of it.
  const nobody =
    query !== null &&
    answer !== null &&
    answer.rows.length === 0 &&
    query.toLowerCase().startsWith(answer.asked.toLowerCase());
  const waiting = query !== null && !nobody && answer?.asked !== query;
  const rows = query !== null && answer ? answer.rows : [];

  function pick(person: PersonRow) {
    if (!mention || caret === null) return;
    const put = putName(value, mention, caret, person.display_name);
    caretNext.current = put.caret;
    setCaret(null);
    onChange(put.text);
    onPick(person);
  }
  const pickRef = useRef(pick);
  useEffect(() => {
    pickRef.current = pick;
  });

  useEffect(() => {
    if (query === null) {
      pickNext.current = false;
      setAnswer(null);
      return;
    }
    if (!waiting) return;
    let old = false;
    const got = (found: readonly PersonRow[]) => {
      if (old) return;
      const rows = found.filter((p) => !p.is_me).slice(0, ROWS_MOST);
      setAnswer({ asked: query, rows });
      setActive(0);
      if (pickNext.current && rows.length > 0) pickRef.current(rows[0]);
      pickNext.current = false;
    };
    const timer = setTimeout(
      () => void searchPeople(query, ROWS_MOST + 1).then(got, () => got([])),
      query === "" ? 0 : PAUSE_MS,
    );
    return () => {
      old = true;
      clearTimeout(timer);
    };
  }, [query, waiting]);

  // The caret after the name, once the text with it is on screen.
  useLayoutEffect(() => {
    if (caretNext.current === null) return;
    const at = caretNext.current;
    caretNext.current = null;
    box.current?.setSelectionRange(at, at);
  }, [value, box]);

  const showing = rows.length > 0;

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    const composing = e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
    if (composing || query === null || !(showing || waiting)) return onKeyDown?.(e);
    const mine = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "Escape") {
      mine();
      setCaret(null);
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      mine();
      if (waiting) pickNext.current = true;
      else pick(rows[Math.min(active, rows.length - 1)]);
    } else if (e.key === "Tab" && showing && !waiting && !e.shiftKey) {
      mine();
      pick(rows[Math.min(active, rows.length - 1)]);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && showing) {
      mine();
      const step = e.key === "ArrowDown" ? 1 : rows.length - 1;
      setActive((a) => (a + step) % rows.length);
    } else {
      onKeyDown?.(e);
    }
  }

  return (
    <div className="min-w-0 flex-1">
      <Input
        {...rest}
        ref={box}
        value={value}
        disabled={disabled}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={listId}
        aria-activedescendant={showing ? optionId(active) : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        // The caret moved with no change to the text: only what is open already follows it.
        onSelect={(e) => {
          const at = e.currentTarget.selectionStart;
          setCaret((was) => (was === null ? null : at));
        }}
        onKeyDown={onKey}
        onBlur={(e) => {
          setCaret(null);
          rest.onBlur?.(e);
        }}
      />
      {/* In flow under the box, as the guest field's is, and always there for `aria-controls`. */}
      <ul
        role="listbox"
        id={listId}
        aria-label={say("People")}
        hidden={!showing}
        className="m-0 mt-1 list-none rounded-[var(--radius-sm)] border border-ink4 p-0 py-1"
      >
        {rows.map((p, i) => (
          <li
            key={p.id}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            // A press picks without taking focus from the box.
            onMouseDown={(e) => {
              e.preventDefault();
              if (!waiting) pick(p);
            }}
            onMouseMove={() => setActive(i)}
            className={`cursor-pointer px-2 py-1 ${i === active ? "bg-accent-soft" : "hover:bg-surface"}`}
          >
            <span className="block truncate text-sm text-ink2">{p.display_name}</span>
            {secondaryLine(p) && (
              <span className="block truncate text-xs text-ink3">{secondaryLine(p)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
