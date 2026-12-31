// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: a bar with the search and the two ways to look, then the map or the list, with what was picked and
// the labels beside it.

import { useMemo, useState, useSyncExternalStore } from "react";
import { Button, Input, SegmentedControl, useTheme } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { openContact } from "../lib/pm";
import { buildGraph, countLabels, findPeople } from "../people/graph";
import { COLOURS } from "../people/palette";
import type { MapStore } from "../people/store";
import { MapCanvas } from "./MapCanvas";
import { PeopleList } from "./PeopleList";
import { Found, Labels, PersonCard } from "./Side";
import { Switch } from "./Switch";

export function PeopleMap({ store }: { store: MapStore }) {
  const { settings, people, others, problem } = useSyncExternalStore(store.subscribe, store.get);
  const { mode } = useTheme();
  const [typed, setTyped] = useState("");
  const [label, setLabel] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  const { you, names, as } = settings;
  const graph = useMemo(() => buildGraph(people ?? [], { you, names }), [people, you, names]);
  const labels = useMemo(() => countLabels(people ?? [], graph, COLOURS), [people, graph]);
  const slots = useMemo(
    () => new Map(labels.flatMap(({ label, slot }) => (slot === undefined ? [] : [[label, slot]]))),
    [labels],
  );
  const searched = useMemo(() => findPeople(typed, graph), [typed, graph]);
  const found = useMemo(() => {
    if (label === null) return searched;
    const has = graph.dots.filter((d) => d.labels.includes(label)).map((d) => d.id);
    return new Set(searched === null ? has : has.filter((id) => searched.has(id)));
  }, [searched, label, graph]);

  const picked = selected === null ? undefined : graph.byId.get(selected);
  const look = { slots, mode };
  const open = (person: string) => {
    setRefused(null);
    openContact(person).catch((error: unknown) =>
      setRefused(error instanceof Error ? error.message : say("PM didn't answer.")),
    );
  };

  if (people === null) {
    return (
      <main className="flex-1 p-4" aria-busy={problem === null} aria-label={say("People Map")}>
        {problem && (
          <div role="alert" className="max-w-prose space-y-3 text-sm text-ink2">
            <p>{problem.text}</p>
            <Button variant="secondary" size="sm" onClick={() => void store.refresh()}>
              {say("Try again")}
            </Button>
          </div>
        )}
      </main>
    );
  }

  if (people.length === 0) {
    return (
      <main className="flex-1 p-4" aria-label={say("People Map")}>
        <p className="max-w-prose text-sm text-ink2">
          {say(
            "Nobody is here yet. Open somebody in People and say what they are to you, or who they are related to, and both of you are on the map.",
          )}
        </p>
      </main>
    );
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col" aria-label={say("People Map")}>
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-rule px-4 py-2">
        <Input
          type="search"
          value={typed}
          aria-label={say("Find somebody")}
          placeholder={say("Find somebody")}
          className="max-w-64"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            const [first] = graph.dots.filter((d) => found?.has(d.id));
            if (e.key === "Enter" && first) setSelected(first.id);
            if (e.key === "Escape") setTyped("");
          }}
        />
        <SegmentedControl
          ariaLabel={say("Show as")}
          value={as}
          options={[
            { value: "map", label: say("Map") },
            { value: "list", label: say("List") },
          ]}
          onChange={(as) => store.change({ as })}
        />
        <p className="text-xs text-ink3">
          {sayCount(graph.dots.length, "{n} person", "{n} people")}
        </p>
      </div>
      {problem && (
        <p role="alert" className="shrink-0 px-4 py-2 text-xs text-hot-text">
          {problem.text}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        {graph.dots.length === 0 ? (
          <div className="min-w-0 flex-1 p-4">
            <p className="max-w-prose text-sm text-ink2">
              {say("Nobody is on the map while both switches are off.")}
            </p>
          </div>
        ) : as === "map" ? (
          <MapCanvas
            graph={graph}
            slots={slots}
            mode={mode}
            found={found}
            selected={picked?.id ?? null}
            onSelect={setSelected}
          />
        ) : (
          <div className="pm-scrollbars min-h-0 min-w-0 flex-1 overflow-y-auto">
            <PeopleList
              graph={graph}
              slots={slots}
              mode={mode}
              found={found}
              onPick={setSelected}
            />
          </div>
        )}
        <aside
          aria-label={say("Beside the map")}
          className="pm-scrollbars max-h-[45%] shrink-0 space-y-5 overflow-y-auto border-t border-rule p-4 sm:max-h-none sm:w-72 sm:border-l sm:border-t-0"
        >
          {picked && (
            <PersonCard dot={picked} graph={graph} look={look} onPick={setSelected} onOpen={open} />
          )}
          {refused && (
            <p role="alert" className="text-xs text-hot-text">
              {refused}
            </p>
          )}
          {!picked && searched !== null && as === "map" && (
            <Found found={found ?? searched} graph={graph} look={look} onPick={setSelected} />
          )}
          <Labels labels={labels} mode={mode} picked={label} onPick={setLabel} />
          <div className="space-y-2" data-help="people-map-switches">
            <Switch
              label={say("You, and what people are to you")}
              checked={you}
              onChange={(you) => store.change({ you })}
            />
            <Switch
              label={say("Names that aren't contacts")}
              checked={names}
              onChange={(names) => store.change({ names })}
            />
          </div>
          {others > 0 && (
            <p className="text-xs text-ink3">
              {sayCount(
                others,
                "{n} contact isn't here, because nothing says who they are to anybody.",
                "{n} contacts aren't here, because nothing says who they are to anybody.",
              )}
            </p>
          )}
        </aside>
      </div>
    </main>
  );
}
