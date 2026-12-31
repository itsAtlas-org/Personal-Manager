// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The box at the top of the Settings rail. While something is typed, what it finds takes the rail's
// place; with nothing typed the rail is there as ever.

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../ui";
import { searchSettings, type SettingsFeatures, type SettingsHit } from "./registry";
import { say, sayCount } from "../../kit/lib/words";

interface Props {
  features: SettingsFeatures;
  onPick: (hit: SettingsHit) => void;
  /** The rail itself. */
  children: ReactNode;
}

export function SettingsSearch({ features, onPick, children }: Props) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const listId = useId();
  const searching = query.trim() !== "";
  const hits = searching ? searchSettings(query, features) : [];
  const chosen = Math.min(at, hits.length - 1);
  const optionId = (i: number) => `${listId}-${i}`;

  function pick(hit: SettingsHit) {
    setQuery("");
    setAt(0);
    onPick(hit);
  }

  function move(to: number) {
    setAt(to);
    document.getElementById(optionId(to))?.scrollIntoView?.({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape" && query !== "") {
      // The first Escape empties the box. Marked as handled, so Settings stays open.
      e.preventDefault();
      setQuery("");
      return;
    }
    if (hits.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move((chosen + 1) % hits.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move((chosen - 1 + hits.length) % hits.length);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      pick(hits[chosen]);
    }
  }

  return (
    <>
      <div className="shrink-0 px-3 pb-3">
        <input
          type="text"
          role="combobox"
          aria-label={say("Find a setting")}
          aria-expanded={hits.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={hits.length > 0 ? optionId(chosen) : undefined}
          placeholder={say("Find a setting")}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
          className="pm-input pm-search w-full rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-ink3"
        />
      </div>
      <p className="sr-only" role="status">
        {searching && hits.length > 0
          ? sayCount(hits.length, "{n} setting found", "{n} settings found")
          : ""}
      </p>
      {searching && hits.length === 0 && (
        <p className="px-4 text-sm text-ink3" role="status">
          {say("No setting matches “{query}”.", { query: query.trim() })}
        </p>
      )}
      <ul
        id={listId}
        role="listbox"
        aria-label={say("Matching settings")}
        hidden={hits.length === 0}
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3"
      >
        {hits.map((hit, i) => (
          <li
            key={hit.section ?? hit.tab}
            id={optionId(i)}
            role="option"
            aria-selected={i === chosen}
            // Pressing keeps focus in the box, where the arrows and Escape are.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => setAt(i)}
            onClick={() => pick(hit)}
            className={cn(
              "cursor-pointer rounded-[var(--radius-sm)] border px-2.5 py-2",
              i === chosen ? "border-ink4 bg-surface" : "border-transparent",
            )}
          >
            <span className="block text-sm font-medium text-ink">{hit.name}</span>
            <span className="block text-xs text-ink3">
              {hit.page} · {hit.hint}
            </span>
          </li>
        ))}
      </ul>
      {!searching && children}
    </>
  );
}
