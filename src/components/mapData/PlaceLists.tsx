// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Postcode lists" in PM's "Map data" window (#1269): the lists of postcodes and towns PM works out where an
// address is by, on this computer. They are no map, and the words say so beside them. The person ticks the
// ones they want and presses once, and nothing else fetches one; they come one after another. Which country
// is asked for says a little about whose addresses are here, so who hears it is said beside the button.

import { useEffect, useRef, useState, type RefObject, type ChangeEvent } from "react";

import { deletePlaceList, downloadPlaceLists, getMapData, stopPlaceList } from "../../lib/ipc";
import type { MapDataInfo, PeopleCountry } from "../../lib/types";
import { Button, Callout, Field, SectionLabel, Select, VisuallyHidden } from "../ui";
import { FocusHeir } from "./FocusHeir";
import {
  listTitle,
  otherCountries,
  placeRows,
  rowWords,
  totalWords,
  type PlaceListRow,
} from "./placeWords";
import { useHold } from "./useHold";
import { RunHint } from "../mods/TickRow";
import { keepUnmarked, useTickRun } from "../../kit/lib/useTickRun";
import { say, sayWith } from "../../kit/lib/words";

const LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/";

/** Whether there is a box to tick for it: it isn't here, and nobody asked for it yet. */
const isToGet = (row: PlaceListRow) => row.here === null && row.coming === null;

/** What became of the lists that were on their way at the last look and aren't now. */
function endedWords(was: readonly string[], info: MapDataInfo): string {
  return was
    .filter((name) => !info.listsComing.includes(name))
    .map((name) => {
      const missed = info.listsMissed.find((list) => list.name === name);
      const here = info.lists.some((list) => list.name === name);
      return `${listTitle(name)}: ${missed ? missed.why : here ? say("downloaded.") : say("stopped.")}`;
    })
    .join(" ");
}

export function PlaceLists({
  info,
  counts,
  asked,
  section,
  onLists,
}: {
  info: MapDataInfo;
  /** The countries people are in, or null when PM couldn't count them. */
  counts: PeopleCountry[] | null;
  /** The country the window was opened on. */
  asked?: string;
  /** For the window to go to it, when it was opened on a country. */
  section: RefObject<HTMLElement | null>;
  /** How things stand after a press here. */
  onLists: (now: MapDataInfo) => void;
}) {
  const [added, setAdded] = useState<string[]>([]);
  /** The country picked to add. A closed list picks one with every letter typed and every arrow, so it is
   *  added by a button. */
  const [other, setOther] = useState("");
  // The country the person came for is ticked, so that one press gets it. The press is still theirs.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(asked === undefined ? [] : [asked]),
  );
  // Only while PM answers, which it does at once: a download holds up nothing in the window.
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Said to a screen reader when one arrives or doesn't: it can take minutes, and nothing else tells it.
  const [was, setWas] = useState(info.listsComing);
  const [said, setSaid] = useState("");
  if (was !== info.listsComing) {
    setWas(info.listsComing);
    const ended = endedWords(was, info);
    if (ended) setSaid(ended);
  }

  const rows = placeRows(counts, info, asked, added);
  const chosen = rows.filter((row) => isToGet(row) && ticked.has(row.name)).map((row) => row.name);
  const held = useHold(true);
  const cantGet = held || busy || chosen.length === 0;

  /** Do one thing, and show how the lists stand after it. False when it didn't work. */
  async function change(what: () => Promise<MapDataInfo>): Promise<boolean> {
    setBusy(true);
    setWrong(null);
    let done = true;
    let now: MapDataInfo | null;
    try {
      now = await what();
    } catch (e) {
      done = false;
      if (alive.current) setWrong(String(e));
      now = await getMapData().catch(() => null);
    }
    if (!alive.current) return false;
    if (now) onLists(now);
    setBusy(false);
    return done;
  }

  const tick = (names: readonly string[], on: boolean) =>
    setTicked((all) => {
      const next = new Set(all);
      for (const name of names)
        if (on) next.add(name);
        else next.delete(name);
      return next;
    });
  const run = useTickRun(
    rows.filter(isToGet).map((row) => row.name),
    tick,
  );

  async function download() {
    if (cantGet) return;
    // The same words as the last time are heard again only when they were gone in between.
    setSaid("");
    const get = async () => {
      const now = await downloadPlaceLists(chosen);
      // One can fail before PM has answered.
      if (alive.current) setSaid(endedWords(chosen, now));
      return now;
    };
    if (await change(get)) setTicked(new Set());
  }

  function add() {
    if (other === "") return;
    setAdded((all) => [...all, other]);
    tick([other], true);
    setOther("");
  }

  async function press({ name, title, coming }: PlaceListRow) {
    if (busy) return;
    setSaid("");
    // It isn't ticked again by itself.
    tick([name], false);
    if (coming) await change(() => stopPlaceList(name));
    else if (await change(() => deletePlaceList(name)))
      setSaid(say("{title}: deleted.", { title }));
  }

  return (
    // Focusable, for the window to begin at it.
    <section ref={section} tabIndex={-1} className="focus:outline-none">
      <SectionLabel as="h3">{say("Postcode lists")}</SectionLabel>
      <p className="mt-2 text-xs text-ink3">
        {say(
          "A postcode list isn't a map. PM needs it to put people's pins on the map, also while you stream the map. Once it's here, placing people works without the internet, but it brings no map to look at.",
        )}
      </p>
      <p className="mt-2 text-xs text-ink3">
        {say(
          "PM works out where an address is on this computer, by these lists, and sends the address to nobody. A list places someone by their postcode or their town, not at the door. Someone PM can't place by these lists isn't on the map, unless PM already knew where their address is.",
        )}
      </p>
      {counts === null && (
        <Callout size="md" className="mt-2">
          {say(
            "PM couldn't count which countries people are in. Close this window and open it again.",
          )}
        </Callout>
      )}
      <RunHint of={rows.filter(isToGet).length} />
      <ul className="mt-2 divide-y divide-border rounded-[var(--radius)] border border-border">
        {rows.map((row) => (
          <Row
            key={row.name}
            row={row}
            busy={busy}
            ticked={ticked.has(row.name)}
            onTick={(e) => run.tick(e, row.name, e.target.checked)}
            list={section}
            onPress={() => void press(row)}
          />
        ))}
      </ul>
      <Field
        label={say("Another country")}
        className="mt-3"
        description={say(
          "For a country that isn't on the list above. Its list helps once somebody has an address there.",
        )}
      >
        {(a11y) => (
          <span className="flex items-center gap-2">
            <Select {...a11y} compact value={other} onChange={(e) => setOther(e.target.value)}>
              <option value="">{say("Choose a country…")}</option>
              {otherCountries(rows, info).map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              aria-label={say("Add the country")}
              aria-disabled={other === "" || undefined}
              className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={add}
            >
              {say("Add")}
            </Button>
          </span>
        )}
      </Field>
      <p className="mt-3 text-xs text-ink3">
        {say(
          "The lists come from GeoNames. It can see your internet address and which countries' lists you ask for, and it publishes nothing about what it keeps of that.",
        )}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {/* `aria-disabled`, so whoever pressed it keeps the focus when nothing is ticked any more. */}
        <Button
          variant="primary"
          aria-disabled={cantGet || undefined}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={() => void download()}
        >
          {say("Download selected")}
        </Button>
        <span role="status" className="min-w-0 flex-1 basis-40 text-xs text-ink3">
          {totalWords(chosen)}
        </span>
      </div>
      {wrong && (
        <Callout size="md" className="mt-2">
          {wrong}
        </Callout>
      )}
      <VisuallyHidden>
        <span role="status" data-testid="place-list-done">
          {said}
        </span>
      </VisuallyHidden>
      <p className="mt-2 text-xs text-ink3">
        {say(
          "PM counted the people on this computer. Every vault here can use the lists, and they're in no backup.",
        )}
      </p>
      <p className="mt-2 text-xs text-ink4">
        {sayWith(
          "Lists: GeoNames, <link>CC BY 4.0</link>. The one for the United Kingdom contains Royal Mail data © Royal Mail copyright and database right 2026.",
          {
            link: (c) => (
              <a
                href={LICENCE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-ink2"
              >
                {c}
              </a>
            ),
          },
        )}
      </p>
    </section>
  );
}

function Row({
  row,
  busy,
  ticked,
  list,
  onTick,
  onPress,
}: {
  row: PlaceListRow;
  busy: boolean;
  ticked: boolean;
  /** Where the focus goes when the whole row does. */
  list: RefObject<HTMLElement | null>;
  onTick: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Take it back while it waits, stop it while it comes, and delete it once it is here. */
  onPress: () => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const id = `place-list-${row.name}`;
  // Stop becomes Delete when the list arrives, maybe just as it is pressed.
  const toDelete = useHold(row.here !== null && row.coming === null);
  const cant = busy || (row.coming === null && toDelete);
  const [does, label] =
    row.coming === "now"
      ? [say("Stop"), say("Stop downloading. {title}", { title: row.title })]
      : row.coming === "waiting"
        ? [say("Cancel"), say("Cancel the download. {title}", { title: row.title })]
        : [say("Delete"), say("Delete. {title}", { title: row.title })];

  const words = (
    <>
      <span className="block break-words text-sm text-ink2">{row.title}</span>
      <span id={`${id}-words`} className="mt-0.5 block text-xs text-ink3">
        {row.coming === "now" ? say("Downloading…") : row.coming ? say("Waiting") : rowWords(row)}
        {isToGet(row) && row.missed !== null && (
          <span className="mt-0.5 block text-st-due">{row.missed}</span>
        )}
      </span>
    </>
  );

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
      {isToGet(row) ? (
        <label
          htmlFor={id}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2"
          onMouseDown={keepUnmarked}
          // The second click of two on the button that stood here a moment ago isn't meant for the box.
          onClick={(e) => {
            if (e.detail > 1) e.preventDefault();
          }}
        >
          <input
            ref={box}
            id={id}
            type="checkbox"
            className="mt-1 shrink-0"
            checked={ticked}
            aria-label={row.title}
            aria-describedby={`${id}-words`}
            onChange={onTick}
          />
          <span className="min-w-0">{words}</span>
        </label>
      ) : (
        <>
          <div className="min-w-0 flex-1 basis-48">{words}</div>
          {/* One button for all three, so whoever pressed it keeps the focus when it becomes the next. */}
          <FocusHeir heir={box} orElse={list}>
            <Button
              size="sm"
              variant={row.coming ? "secondary" : "tertiary"}
              aria-label={label}
              aria-disabled={cant || undefined}
              className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={() => {
                if (!cant) onPress();
              }}
            >
              {does}
            </Button>
          </FocusHeir>
        </>
      )}
    </li>
  );
}
