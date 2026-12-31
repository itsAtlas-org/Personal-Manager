// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Something with a name, a folder or a tag, found by typing a few letters of it: Enter takes the one that
// is marked, and a name that isn't there yet can be made one.

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Input, Popover, cn } from "../ui";
import { say } from "../../kit/lib/words";

/** How many are drawn at once, in a list that scrolls; more letters find the rest. */
const SHOWN = 200;

export interface Named {
  id: number;
  name: string;
}

interface Props<T extends Named> {
  trigger: (o: { open: boolean; toggle: () => void }) => ReactNode;
  /** What this picks, for the panel, its field and its list, and what to say when there is nothing. */
  words: { panel: string; field: string; list: string; none: string };
  /** What making one of a new name says. */
  fresh: (name: string) => string;
  /** All of them. */
  all: readonly T[];
  /** The ones the letters find, the best first. */
  find: (typed: string) => readonly T[];
  draw?: (name: string) => ReactNode;
  /** The ones that are on: picking goes on until the person closes the panel, and a pick turns one on or off. */
  chosen?: ReadonlySet<number>;
  onPick: (one: Named) => void;
  /** Make one, and give back its id. Without it only what is there can be picked. */
  onMake?: (name: string) => Promise<number>;
}

export function NamePick<T extends Named>(p: Props<T>) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);

  const name = typed.trim();
  const hits = p.find(name).slice(0, SHOWN);
  const isNew =
    p.onMake !== undefined &&
    name !== "" &&
    !p.all.some((f) => f.name.toLowerCase() === name.toLowerCase());
  const count = hits.length + (isNew ? 1 : 0);
  const marked = Math.min(at, count - 1);
  const goesOn = p.chosen !== undefined;

  function change(next: boolean) {
    setOpen(next);
    setTyped("");
    setAt(0);
    setError(null);
  }

  async function choose(index: number) {
    if (making) return;
    const hit = hits[index];
    if (hit) {
      change(goesOn);
      p.onPick({ id: hit.id, name: hit.name });
      return;
    }
    if (!isNew || !p.onMake) return;
    setMaking(true);
    setError(null);
    try {
      const id = await p.onMake(name);
      change(goesOn);
      p.onPick({ id, name });
    } catch (e) {
      setError(String(e));
    } finally {
      setMaking(false);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (count > 0) void choose(marked);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && count > 0) {
      e.preventDefault();
      const next = (marked + (e.key === "ArrowDown" ? 1 : count - 1)) % count;
      setAt(next);
      list.current?.children[next]?.scrollIntoView?.({ block: "nearest" });
    }
  }

  const option = (index: number, label: string, fresh = false) => (
    <li
      key={fresh ? "new" : hits[index].id}
      id={`${listId}-${index}`}
      role="option"
      aria-label={label}
      aria-selected={index === marked}
      aria-checked={p.chosen && !fresh ? p.chosen.has(hits[index].id) : undefined}
      // The field keeps the focus, so typing goes on.
      onMouseDown={(e) => e.preventDefault()}
      onMouseMove={() => setAt(index)}
      onClick={() => void choose(index)}
      className={cn(
        "cursor-pointer rounded-[var(--radius-sm)] px-2 py-1.5 text-sm",
        // In sight under a long list.
        fresh ? "sticky bottom-0 bg-panel text-accent-text" : "text-ink2",
        index === marked && "bg-accent-soft",
      )}
    >
      {p.chosen && !fresh ? (
        <span className="flex items-baseline gap-2">
          <span aria-hidden className="w-4 shrink-0 text-accent-text">
            {p.chosen.has(hits[index].id) ? "✓" : ""}
          </span>
          <span className="min-w-0 break-words">{label}</span>
        </span>
      ) : fresh || !p.draw ? (
        label
      ) : (
        p.draw(label)
      )}
    </li>
  );

  return (
    <Popover
      align="left"
      escapeClipping
      withinDialog
      ariaLabel={p.words.panel}
      open={open}
      onOpenChange={change}
      trigger={p.trigger}
    >
      <div className="flex w-[min(26rem,calc(100vw-2rem))] flex-col gap-1 p-1">
        <Input
          autoFocus
          role="combobox"
          aria-label={p.words.field}
          aria-expanded={count > 0}
          aria-controls={listId}
          aria-activedescendant={count > 0 ? `${listId}-${marked}` : undefined}
          placeholder={p.words.field}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setAt(0);
            setError(null);
            list.current?.scrollTo?.({ top: 0 });
          }}
          onKeyDown={onKeyDown}
        />
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={p.words.list}
          className="m-0 max-h-[min(24rem,50vh)] list-none overflow-y-auto p-0"
        >
          {hits.map((f, i) => option(i, f.name))}
          {isNew &&
            option(hits.length, making ? say("Making {name}…", { name }) : p.fresh(name), true)}
        </ul>
        {count === 0 && <p className="px-2 py-1.5 text-xs text-ink3">{p.words.none}</p>}
        {error !== null && (
          <p role="alert" className="px-2 py-1.5 text-xs text-ink2">
            {error}
          </p>
        )}
      </div>
    </Popover>
  );
}
