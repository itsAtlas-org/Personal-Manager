// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who a relation is, in the editor (#1406): a box that searches the user's people as they type. Picking
// one links the relation to that person, whose name the row then follows; carrying on without picking
// keeps the words as typed. A name saved before is offered the people of exactly that name, and is never
// linked by itself.

import { useEffect, useRef, useState } from "react";
import { searchPeople } from "../../lib/ipc";
import { foldName, secondaryLine } from "../../lib/people";
import type { EditorRow } from "../../lib/personDraft";
import type { PersonRow } from "../../lib/types";
import { Button, Input } from "../ui";
import { say } from "../../kit/lib/words";

const SEARCH_DELAY_MS = 200;
const RESULTS_MAX = 6;

interface Props {
  row: EditorRow;
  /** What the row is called to a screen reader: "Their relation 1". */
  name: string;
  /** Whose record this is, never offered to themselves. */
  self?: number;
  onChange: (patch: Partial<EditorRow>) => void;
}

export function RelationName({ row, name, self, onChange }: Props) {
  const [typed, setTyped] = useState(false);
  const [found, setFound] = useState<PersonRow[]>([]);
  const box = useRef<HTMLInputElement>(null);
  const unlink = useRef<HTMLButtonElement>(null);
  // Linking and unlinking swap the box for the name and back: focus goes along.
  const moved = useRef(false);
  const linked = row.linked !== null;
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (linked ? unlink.current : box.current)?.focus();
  }, [linked]);

  const query = linked ? "" : row.value.trim();
  useEffect(() => {
    setFound([]);
    if (query === "") return;
    let live = true;
    const t = window.setTimeout(
      () => {
        // One more than is shown, for the person themselves. A failed search offers nobody: the name
        // can still be typed.
        void Promise.resolve(searchPeople(query, RESULTS_MAX + 1)).then(
          (rows) => {
            if (!live || !Array.isArray(rows)) return;
            const others = rows.filter((r) => r.id !== self);
            const same = (r: PersonRow) => foldName(r.display_name) === foldName(query);
            setFound((typed ? others : others.filter(same)).slice(0, RESULTS_MAX));
          },
          () => undefined,
        );
      },
      typed ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [query, typed, self]);

  function link(to: PersonRow) {
    moved.current = true;
    onChange({ value: to.display_name, linked: to.id });
  }

  if (linked) {
    return (
      <div className="flex min-w-40 flex-wrap items-center gap-2 py-1 text-sm">
        <span className="min-w-0 break-words text-ink">{row.value}</span>
        <span className="text-xs text-ink3">{say("in your People")}</span>
        <Button
          ref={unlink}
          variant="tertiary"
          size="xs"
          aria-label={say("Unlink {name} from {value}", { name, value: row.value })}
          onClick={() => {
            moved.current = true;
            setTyped(false);
            onChange({ linked: null });
          }}
        >
          {say("Unlink")}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex min-w-40 flex-col gap-1">
      <Input
        ref={box}
        aria-label={name}
        placeholder={say("Their name")}
        autoComplete="off"
        value={row.value}
        onChange={(e) => {
          setTyped(true);
          onChange({ value: e.target.value });
        }}
      />
      {found.length > 0 && (
        <>
          <p className="text-xs text-ink3">
            {typed
              ? say("Pick someone to link them, or just keep the name.")
              : say("Is this someone in your People?")}
          </p>
          <ul
            aria-label={say("People to link {name} to", { name })}
            className="m-0 flex list-none flex-col gap-0.5 p-0"
          >
            {found.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => link(r)}
                  className="flex w-full flex-col rounded-[var(--radius-sm)] px-2 py-1 text-left hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent-text"
                >
                  <span className="text-sm text-ink">{r.display_name}</span>
                  {secondaryLine(r) && (
                    <span className="text-xs text-ink3">{secondaryLine(r)}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
