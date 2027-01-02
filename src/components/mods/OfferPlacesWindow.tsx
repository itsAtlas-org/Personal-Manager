// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own list of the places a mod offers (`places.offer`, #1707): what Travel or World Map knows of them from the
// files the person brought in there. The person ticks the ones PM should know, and can name each and say what it
// is. Nothing is ticked for them, and nothing is kept before they press the button. The mod learns that the window
// opened, and never what came of it (INVARIANTS.md I-60).
//
// The ones on the person's own list already aren't offered again; PM's backend says which those are. As with the
// other lists the button waits a moment, because the mod chose when this window appeared (`useHold`).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OwnPlaceKind, PlaceOffered } from "../../kit/mapData";
import { useTickRun } from "../../kit/lib/useTickRun";
import { say, sayCount, sayList } from "../../kit/lib/words";
import { formatNumber } from "../../lib/format";
import { keepOfferedPlaces, lookAtOfferedPlaces } from "../../lib/ipc";
import type { OfferedViews } from "../../lib/types";
import { MapDataWindow } from "../mapData/MapDataWindow";
import { useHold } from "../mapData/useHold";
import { PLACE_KINDS } from "../placeWords";
import { Button, Callout, Dialog, Input, Select } from "../ui";
import type { ModSource } from "./modPageHooks";
import { modText } from "./modText";
import { RunHint, TickRow } from "./TickRow";

/** From how many on the list can be searched. */
const SEARCH_FROM = 10;
/** How many are drawn at first, and with each press for more. */
const PAGE = 50;
/** How many of the ones that PM has already are named. */
const KNOWN_NAMED = 5;

/** What the person made of one. */
interface Made {
  name: string;
  kind: OwnPlaceKind;
  /** Null until they say: then it goes by the kind. */
  spot: boolean | null;
}

/** Home and work are no use to the kilometre; of any other place PM keeps the town unless asked. */
const isSpot = ({ kind, spot }: Made): boolean => spot ?? kind !== "other";

export function OfferPlacesWindow({
  from,
  session,
  offered,
  onClose,
}: {
  from: ModSource;
  /** The frame that offers them. */
  session: string;
  offered: readonly PlaceOffered[];
  onClose: () => void;
}) {
  const name = modText(from.name);
  const [views, setViews] = useState<OfferedViews | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [made, setMade] = useState<ReadonlyMap<number, Made>>(new Map());
  const [search, setSearch] = useState("");
  const [most, setMost] = useState(PAGE);
  const [getting, setGetting] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const [kept, setKept] = useState<number | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true);

  const look = useCallback(() => {
    lookAtOfferedPlaces(offered).then(
      (now) => {
        if (alive.current) setViews(now);
      },
      (e: unknown) => {
        if (alive.current) setWrong(String(e));
      },
    );
  }, [offered]);
  useEffect(() => {
    alive.current = true;
    look();
    return () => {
      alive.current = false;
    };
  }, [look]);

  const known = useMemo(
    () => [...new Set((views?.places ?? []).flatMap((v) => v.known ?? []))],
    [views],
  );
  const rows = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (views?.places ?? []).flatMap((view, n) =>
      view.known === null && `${offered[n].name} ${view.town ?? ""}`.toLowerCase().includes(words)
        ? [{ n, place: offered[n], town: view.town }]
        : [],
    );
  }, [views, offered, search]);
  const shown = rows.slice(0, most);
  const left = (views?.places ?? []).filter((v) => v.known === null).length;

  const madeOf = (n: number): Made =>
    made.get(n) ?? { name: modText(offered[n].name), kind: offered[n].kind, spot: null };
  const change = (n: number, to: Partial<Made>) =>
    setMade((was) => new Map(was).set(n, { ...madeOf(n), ...to }));
  const { tick } = useTickRun(
    shown.map((row) => row.n),
    (ns, on) =>
      setTicked((was) => {
        const now = new Set(was);
        for (const n of ns) {
          if (on) now.add(n);
          else now.delete(n);
        }
        return now;
      }),
  );

  /** Only the town is wanted, and PM can't say which that is. */
  const isLost = (n: number): boolean =>
    offered[n].exact !== "town" && !isSpot(madeOf(n)) && views?.places[n].town === null;
  const all = [...ticked].sort((a, b) => a - b);
  const lost = all.some(isLost);
  const nameless = all.some((n) => madeOf(n).name.trim() === "");
  const held = useHold(views !== null);

  async function keep() {
    setKeeping(true);
    setWrong(null);
    try {
      const places = all.map((n) => {
        const { at, exact } = offered[n];
        const one = madeOf(n);
        return { name: one.name, kind: one.kind, place: { at, exact }, spot: isSpot(one) };
      });
      const done = await keepOfferedPlaces(session, places);
      if (!alive.current) return;
      if (done) setKept(all.length);
      else setWrong(say("{name} isn't open any more. Open its tab and ask again.", { name }));
    } catch (e) {
      if (alive.current) setWrong(String(e));
    }
    if (alive.current) setKeeping(false);
  }

  if (getting) {
    return (
      <MapDataWindow
        country=""
        onClose={() => {
          setGetting(false);
          look();
        }}
      />
    );
  }

  if (kept !== null) {
    return (
      <Dialog
        open
        widthClassName="max-w-md"
        title={say("Your places")}
        onClose={onClose}
        footer={
          <Button variant="primary" onClick={onClose}>
            {say("Done")}
          </Button>
        }
      >
        <p role="status" className="mt-2 text-sm text-ink2">
          {sayCount(
            kept,
            "PM added {n} place to your list. You can change it in the Teach tab, under Your places.",
            "PM added {n} places to your list. You can change them in the Teach tab, under Your places.",
            { n: formatNumber(kept) },
          )}
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      chrome="bar"
      widthClassName="max-w-lg"
      title={say("Which of these are your places?")}
      closeLabel={say("Cancel")}
      onClose={onClose}
      footer={
        <Button
          variant="primary"
          disabled={held || keeping || all.length === 0 || lost || nameless}
          onClick={() => void keep()}
        >
          {all.length === 0
            ? say("Add to your places")
            : sayCount(all.length, "Add {n} place", "Add {n} places", {
                n: formatNumber(all.length),
              })}
        </Button>
      }
    >
      <p className="text-sm text-ink2">
        {say(
          "{name} found these in the files you gave it. Tick the ones PM should know by name. {name} isn't told which you tick.",
          { name },
        )}
      </p>
      {wrong && (
        <Callout tone="danger" className="mt-3">
          {wrong}
        </Callout>
      )}
      {views === null && !wrong && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("Looking…")}
        </p>
      )}
      {views !== null && left === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("PM knows all of these already.")}
        </p>
      )}
      {left >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label={say("Search by name or town")}
          placeholder={say("Search by name or town")}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setMost(PAGE);
          }}
          className="mt-4 w-full px-3 py-1.5 text-sm"
        />
      )}
      {left > 0 && rows.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("None of them has those words.")}
        </p>
      )}
      <RunHint of={shown.length} />
      {shown.length > 0 && (
        <ul aria-label={say("Places")} className="mt-3 divide-y divide-border">
          {shown.map(({ n, place, town }) => (
            <TickRow
              key={n}
              checked={ticked.has(n)}
              onTick={(e, on) => tick(e, n, on)}
              title={modText(place.name)}
              about={about(place, town)}
            >
              {ticked.has(n) && (
                <Details
                  made={madeOf(n)}
                  place={place}
                  isLost={isLost(n)}
                  needsList={views?.towns === false}
                  onChange={(to) => change(n, to)}
                  onGetList={() => setGetting(true)}
                />
              )}
            </TickRow>
          ))}
        </ul>
      )}
      {rows.length > most && (
        <Button
          size="sm"
          variant="tertiary"
          className="mt-3"
          onClick={() => setMost((was) => was + PAGE)}
        >
          {say("Show more")}
        </Button>
      )}
      {known.length > 0 && left > 0 && (
        <p className="mt-4 text-xs text-ink3">
          {known.length > KNOWN_NAMED
            ? say("On your list already: {names} and more.", {
                names: known.slice(0, KNOWN_NAMED).join(", "),
              })
            : say("On your list already: {names}.", {
                names: sayList(known),
              })}
        </p>
      )}
    </Dialog>
  );
}

/** "Home · Leeds, United Kingdom · about 240 nights". */
function about({ kind, nights = 0, days = 0 }: PlaceOffered, town: string | null): string {
  return [
    ...(kind === "other" ? [] : [PLACE_KINDS[kind]]),
    ...(town === null ? [] : [town]),
    ...(nights > 0
      ? [sayCount(nights, "about {n} night", "about {n} nights", { n: formatNumber(nights) })]
      : days > 0
        ? [sayCount(days, "{n} day", "{n} days", { n: formatNumber(days) })]
        : []),
  ].join(" · ");
}

/** What the person can still say of one they ticked. */
function Details({
  made,
  place,
  isLost,
  needsList,
  onChange,
  onGetList,
}: {
  made: Made;
  place: PlaceOffered;
  isLost: boolean;
  /** PM lacks the list of towns, which the person can get. */
  needsList: boolean;
  onChange: (to: Partial<Made>) => void;
  onGetList: () => void;
}) {
  return (
    <div className="space-y-2 pb-3 pl-7">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Input
          aria-label={say("Name")}
          value={made.name}
          maxLength={80}
          onChange={(e) => onChange({ name: e.target.value })}
          className="w-full"
        />
        <Select
          aria-label={say("What it is")}
          value={made.kind}
          onChange={(e) => onChange({ kind: e.target.value as OwnPlaceKind })}
        >
          {(Object.keys(PLACE_KINDS) as OwnPlaceKind[]).map((kind) => (
            <option key={kind} value={kind}>
              {PLACE_KINDS[kind]}
            </option>
          ))}
        </Select>
      </div>
      {place.exact === "town" ? (
        <p className="text-xs text-ink3">{say("The town only")}</p>
      ) : (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-ink2">
          <input
            type="checkbox"
            checked={isSpot(made)}
            onChange={(e) => onChange({ spot: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          {place.exact === "spot"
            ? say("Keep the exact spot")
            : say("Keep about where it is, not only the town")}
        </label>
      )}
      {isLost &&
        (needsList ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
            <p>{say("To keep only the town, PM needs its list of towns.")}</p>
            <Button size="sm" variant="secondary" onClick={onGetList}>
              {say("Get the lists")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-ink2">
            {say("There is no town near there. Keep the exact spot instead.")}
          </p>
        ))}
    </div>
  );
}
