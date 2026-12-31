// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One line of people a mail goes to. Each is a chip with a name and an address; the box after them takes
// an address, or a few letters of somebody in People or somebody written to before. As in the calendar's
// guest field, nothing is picked until an arrow key or the pointer does, so Enter adds what was typed.

import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { isEmail, sameAddress, splitAddresses } from "../../lib/calendarEdit/guests";
import { mailPeople, peopleGuestMatches } from "../../lib/ipc";
import type { MailParty } from "../../lib/types";
import { IconButton } from "../ui";
import { cn } from "../ui/cn";
import { say } from "../../kit/lib/words";

const LOOK_AFTER_MS = 150;
const SHOWN = 6;

/** Whose name or address has these words: in People first, then who was written to before. */
async function whoIs(words: string): Promise<MailParty[]> {
  const [people, written] = await Promise.all([
    peopleGuestMatches(words, SHOWN).catch(() => []),
    mailPeople(words).catch(() => []),
  ]);
  const all = [...people.map((p) => ({ name: p.name, address: p.email })), ...written];
  return all.filter((p, i) => all.findIndex((q) => sameAddress(q.address, p.address)) === i);
}

interface Props {
  label: string;
  list: readonly MailParty[];
  /** Everybody on the mail already, on any line. */
  taken: readonly MailParty[];
  autoFocus?: boolean;
  onChange: (list: MailParty[]) => void;
  /** What stands in the box and is no address, or null: it wouldn't go out. */
  onLeft: (text: string | null) => void;
}

export function Recipients({ label, list, taken, autoFocus, onChange, onLeft }: Props) {
  const id = useId();
  const [typed, setTypedState] = useState("");
  // As the handlers read it: a Tab's add and the blur after it are one key press.
  const now = useRef("");
  const [found, setFound] = useState<MailParty[]>([]);
  const [at, setAt] = useState(-1);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const asked = useRef(0);

  const setTyped = (next: string) => {
    now.current = next;
    setTypedState(next);
    onLeft(next.trim() === "" ? null : next.trim());
  };

  const words = typed.trim();
  useEffect(() => {
    const n = ++asked.current;
    if ([...words].length < 2) {
      setFound([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void whoIs(words).then((people) => {
        if (n !== asked.current) return;
        // Another order under the keys: Enter never adds somebody who wasn't marked.
        setAt(-1);
        setFound(people);
      });
    }, LOOK_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [words]);

  const offered = found
    .filter((p) => !taken.some((t) => sameAddress(t.address, p.address)))
    .slice(0, SHOWN);
  const showing = open && offered.length > 0;

  function add(people: readonly MailParty[]) {
    const next = [...list];
    for (const p of people)
      if (![...taken, ...next].some((t) => sameAddress(t.address, p.address))) next.push(p);
    if (next.length > list.length) onChange(next);
  }

  /** Add the addresses in `text`, and leave the rest in the box. */
  function commit(text: string) {
    const pieces = splitAddresses(text);
    const good = pieces.filter(isEmail);
    add(good.map((address) => ({ name: "", address })));
    setTyped(good.length > 0 ? pieces.filter((p) => !isEmail(p)).join(" ") : text.trim());
    setOpen(false);
    setAt(-1);
  }

  function pick(p: MailParty) {
    add([p]);
    setTyped("");
    setOpen(false);
    setAt(-1);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // An input method's keys are its own.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && offered.length > 0) {
      e.preventDefault();
      const n = offered.length;
      setOpen(true);
      setAt((a) => (e.key === "ArrowDown" ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      // On to the last look, with what stands here.
      if (words) commit(now.current);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (showing && at >= 0) pick(offered[at]);
      else if (words) commit(now.current);
    } else if ((e.key === "," || e.key === ";") && isEmail(now.current)) {
      e.preventDefault();
      commit(now.current);
    } else if (e.key === "Escape" && showing) {
      e.stopPropagation();
      setOpen(false);
      setAt(-1);
    } else if (e.key === "Backspace" && now.current === "" && list.length > 0) {
      onChange(list.slice(0, -1));
    }
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData("text");
    if (!splitAddresses(text).some(isEmail)) return;
    e.preventDefault();
    commit([now.current, text].filter((t) => t.trim() !== "").join(", "));
  }

  return (
    <div className="flex items-start gap-2">
      <label htmlFor={id} className="w-10 shrink-0 py-1 text-xs text-ink3">
        {label}
      </label>
      <div className="relative min-w-0 flex-1">
        {/* The box and its chips are one field: a press beside them is a press in the box. */}
        <div
          className="pm-input flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-1.5 py-1 focus-within:border-accent-text focus-within:shadow-[0_0_0_1px_var(--accent-text)]"
          onMouseDown={(e) => {
            if (e.target !== e.currentTarget) return;
            e.preventDefault();
            box.current?.focus();
          }}
        >
          {list.map((p) => (
            <span
              key={p.address}
              title={p.address}
              className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded-full border border-border2 pl-2 text-xs text-ink2"
            >
              <span className="min-w-0 truncate">{p.name || p.address}</span>
              <IconButton
                label={say("Remove {x}", { x: p.name || p.address })}
                variant="subtle"
                onClick={() => {
                  onChange(list.filter((x) => x !== p));
                  box.current?.focus();
                }}
              >
                ×
              </IconButton>
            </span>
          ))}
          <input
            ref={box}
            id={id}
            autoFocus={autoFocus}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showing}
            aria-controls={`${id}-list`}
            aria-activedescendant={showing && at >= 0 ? `${id}-${at}` : undefined}
            className="pm-field-in-box min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm text-ink2 outline-none"
            onChange={(e) => {
              setTyped(e.target.value);
              setOpen(true);
              setAt(-1);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => {
              setOpen(false);
              if (now.current.trim() !== "") commit(now.current);
            }}
          />
        </div>
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label={say("People for {label}", { label })}
          hidden={!showing}
          className="absolute inset-x-0 top-full z-20 m-0 mt-1 list-none rounded-[var(--radius-sm)] border border-ink4 bg-panel p-1 shadow-lg"
        >
          {offered.map((p, i) => (
            <li
              key={p.address}
              id={`${id}-${i}`}
              role="option"
              aria-selected={showing && i === at}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(p);
              }}
              onMouseMove={() => setAt(i)}
              className={cn(
                "cursor-pointer rounded-[var(--radius-sm)] px-2 py-1",
                i === at && "bg-accent-soft",
              )}
            >
              <span className="block truncate text-sm text-ink2">{p.name || p.address}</span>
              {p.name && <span className="block truncate text-xs text-ink3">{p.address}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
