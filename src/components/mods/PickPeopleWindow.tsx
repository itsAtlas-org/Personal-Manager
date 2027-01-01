// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own list of people, for a mod that asked for it to help the person remember who somebody is (`ui.pickPeople`).
// Whoever is at the event it asked for comes first, and anybody else of the address book is found by name. Under each
// one who is ticked stands what PM knows of them, ticked too but for the notes, and the person takes off what the mod
// needn't have. Only the button hands it over, and the mod is told nothing when the window is closed.
//
// A way to reach somebody is never here: no phone number, email or address (`people/for_remembering.rs`). As with the
// other lists the mod's frame never sees any of this, and the button waits a moment (`useHold`).

import { useEffect, useRef, useState } from "react";

import { useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";
import { factWords } from "../../kit/peoplePick";
import { formatNumber } from "../../lib/format";
import { modFindPeople, modHandPeople, modPeopleAt } from "../../lib/ipc";
import type { ModEvent, ModPeopleAt, ModPerson } from "../../lib/modsTypes";
import { useHold } from "../mapData/useHold";
import { Button, Callout, Dialog, Input } from "../ui";
import { PEOPLE_MAX, type ModSource } from "./modPageHooks";
import { modText } from "./modText";
import { RunHint, TickRow } from "./TickRow";

/** How long the typing rests before PM looks. */
const REST_MS = 200;

/** What is ticked at first of somebody who is ticked. Notes may say anything, so they are the person's own choice. */
const first = (one: ModPerson): string[] =>
  one.facts.filter((fact) => fact.kind !== "notes").map((fact) => fact.id);

/** The line under somebody's name: the first things PM knows. */
function about(one: ModPerson): string {
  const said = one.facts.slice(0, 2).map((fact) => factWords(fact).said);
  return said.length > 0 ? said.join(" · ") : say("PM knows only the name");
}

/** What PM knows of somebody who is ticked. */
function Facts({
  one,
  ticked,
  onTick,
}: {
  one: ModPerson;
  ticked: ReadonlySet<string>;
  onTick: (id: string, on: boolean) => void;
}) {
  if (one.facts.length === 0) return null;
  return (
    <li>
      <ul aria-label={one.name} className="mb-2 ml-7 border-l border-border pl-3">
        {one.facts.map((fact) => {
          const words = factWords(fact);
          return (
            <li key={fact.id}>
              <label className="flex cursor-pointer items-start gap-2 py-1 text-sm">
                <input
                  type="checkbox"
                  checked={ticked.has(fact.id)}
                  onChange={(e) => onTick(fact.id, e.target.checked)}
                  className="mt-1 accent-[var(--accent)]"
                />
                <span className="min-w-0 break-words text-ink">
                  <span className="text-ink3">{words.about}</span> {words.said}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

export function PickPeopleWindow({
  from,
  session,
  event,
  onClose,
}: {
  from: ModSource;
  /** The frame that asked, which is the one that is told. */
  session: string;
  event: ModEvent | null;
  onClose: () => void;
}) {
  const name = modText(from.name);
  // Undefined until PM has looked; null for no event, or one that has gone.
  const [at, setAt] = useState<ModPeopleAt | null | undefined>(event === null ? null : undefined);
  const [found, setFound] = useState<ModPerson[] | null>(null);
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  // Whoever was ticked out of a search stays in the list when the words change.
  const [kept, setKept] = useState<readonly ModPerson[]>([]);
  const [guests, setGuests] = useState<ReadonlySet<string>>(new Set());
  const [handing, setHanding] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    if (event !== null) {
      modPeopleAt(event).then(
        (who) => {
          if (alive.current) setAt(who);
        },
        (e: unknown) => {
          if (alive.current) setWrong(String(e));
        },
      );
    }
    return () => {
      alive.current = false;
    };
  }, [event]);

  useEffect(() => {
    let current = true;
    const t = setTimeout(
      () => {
        modFindPeople(search.trim()).then(
          (people) => {
            if (current) setFound(people);
          },
          (e: unknown) => {
            if (current) setWrong(String(e));
          },
        );
      },
      search === "" ? 0 : REST_MS,
    );
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [search]);

  const there = at?.people ?? [];
  const others = at?.others ?? [];
  const isThere = new Set(there.map((one) => one.key));
  const stays = kept.filter((one) => ticked.has(one.key));
  const isKept = new Set(stays.map((one) => one.key));
  const rest = [
    ...stays,
    ...(found ?? []).filter((one) => !isThere.has(one.key) && !isKept.has(one.key)),
  ];
  const all = [...there, ...rest];

  const put = (keys: readonly string[], on: boolean) => {
    const now = new Map(ticked);
    for (const one of all.filter((person) => keys.includes(person.key))) {
      if (!on) now.delete(one.key);
      else if (!now.has(one.key)) now.set(one.key, new Set(first(one)));
    }
    setTicked(now);
    setKept(rest.filter((one) => now.has(one.key)));
  };
  const { tick } = useTickRun(
    all.map((one) => one.key),
    put,
  );
  const putFact = (key: string, id: string, on: boolean) =>
    setTicked((was) => {
      const facts = new Set(was.get(key));
      if (on) facts.add(id);
      else facts.delete(id);
      return new Map(was).set(key, facts);
    });
  const putGuests = (names: readonly string[], on: boolean) =>
    setGuests((was) => new Set([...was].filter((n) => !names.includes(n)).concat(on ? names : [])));

  const held = useHold(at !== undefined && found !== null);
  const many = ticked.size + guests.size;
  const everyone = there.length + others.length;
  const everyoneTicked =
    there.every((one) => ticked.has(one.key)) && others.every((one) => guests.has(one));

  async function hand() {
    setHanding(true);
    setWrong(null);
    try {
      const people = [...ticked].map(([key, facts]) => ({ key, facts: [...facts] }));
      if (await modHandPeople(session, people, event, [...guests])) {
        onClose();
        return;
      }
      if (alive.current)
        setWrong(say("{name} isn't open any more. Open its tab and ask again.", { name }));
    } catch (e) {
      if (alive.current) setWrong(String(e));
    }
    if (alive.current) setHanding(false);
  }

  const rows = (people: readonly ModPerson[]) =>
    people.flatMap((one) => {
      const facts = ticked.get(one.key);
      return [
        <TickRow
          key={one.key}
          checked={facts !== undefined}
          onTick={(e, on) => tick(e, one.key, on)}
          title={one.name}
          about={about(one)}
        />,
        ...(facts
          ? [
              <Facts
                key={`${one.key} facts`}
                one={one}
                ticked={facts}
                onTick={(id, on) => putFact(one.key, id, on)}
              />,
            ]
          : []),
      ];
    });

  const atTitle = at ? say("At “{title}”", { title: at.title }) : "";
  return (
    <Dialog
      open
      chrome="bar"
      widthClassName="max-w-lg"
      title={say("Choose people")}
      closeLabel={say("Cancel")}
      onClose={onClose}
      footer={
        <Button
          variant="primary"
          disabled={held || handing || many === 0 || many > PEOPLE_MAX}
          onClick={() => void hand()}
        >
          {many === 0 ? say("Hand over") : say("Hand over {n}", { n: formatNumber(many) })}
        </Button>
      }
    >
      <p className="text-sm text-ink2">
        {say(
          "{name} gets the names of the people you tick here, and what is ticked under each. It never gets a phone number, an email or an address.",
          { name },
        )}
      </p>
      {wrong && (
        <Callout tone="danger" className="mt-3">
          {wrong}
        </Callout>
      )}
      {at === undefined && !wrong && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("Looking who is there…")}
        </p>
      )}
      {event !== null && at === null && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("PM can't find that event any more. You can still choose people by name.")}
        </p>
      )}
      {at && everyone === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("Nobody but you is on “{title}”. You can choose people by name.", {
            title: at.title,
          })}
        </p>
      )}
      <RunHint of={all.length} />
      {at && everyone > 0 && (
        <section aria-label={atTitle} className="mt-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="min-w-0 break-words text-xs font-medium text-ink2">{atTitle}</h3>
            {everyone > 1 && (
              <Button
                size="sm"
                variant="tertiary"
                onClick={() => {
                  put([...isThere], !everyoneTicked);
                  putGuests(others, !everyoneTicked);
                }}
              >
                {everyoneTicked ? say("Untick everyone") : say("Tick everyone")}
              </Button>
            )}
          </div>
          <ul className="mt-1 divide-y divide-border">
            {rows(there)}
            {others.map((guest) => (
              <TickRow
                key={`guest ${guest}`}
                checked={guests.has(guest)}
                onTick={(_, on) => putGuests([guest], on)}
                title={guest}
                about={say("Not in your contacts, so only the name")}
              />
            ))}
          </ul>
        </section>
      )}
      {(at !== undefined || wrong) && (
        <section aria-label={say("Your contacts")} className="mt-4">
          <h3 className="text-xs font-medium text-ink2">{say("Your contacts")}</h3>
          <Input
            type="search"
            aria-label={say("Search by name or company")}
            placeholder={say("Search by name or company")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="mt-2 w-full px-3 py-1.5 text-sm"
          />
          <ul className="mt-1 divide-y divide-border">{rows(rest)}</ul>
          {found !== null && rest.length === 0 && (
            <p role="status" className="mt-2 text-sm text-ink3">
              {search.trim() === ""
                ? say("There is nobody else in your contacts.")
                : say("Nobody else has that name.")}
            </p>
          )}
        </section>
      )}
      {many > PEOPLE_MAX && (
        <p role="status" className="mt-3 text-sm text-ink3">
          {say(
            "That is more than {peoplemax} in one go. Untick some, and ask again for the rest.",
            {
              peoplemax: PEOPLE_MAX,
            },
          )}
        </p>
      )}
    </Dialog>
  );
}
