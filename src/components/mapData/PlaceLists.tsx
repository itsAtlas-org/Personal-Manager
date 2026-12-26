// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Place people on the map" in PM's "Map data" window (#1269): the lists of postcodes and towns PM works out
// where an address is by, on this computer. One press fetches one list, and nothing else does. Which country
// is asked for says a little about whose addresses are here, so who hears it is said beside the buttons.

import { useEffect, useRef, useState } from "react";

import { deletePlaceList, downloadPlaceList, getMapData } from "../../lib/ipc";
import type { MapDataInfo, PeopleCountry } from "../../lib/types";
import { Button, Callout, SectionLabel, VisuallyHidden } from "../ui";
import { placeRows, rowWords, type PlaceListRow } from "./placeWords";
import { useHold } from "./useHold";

const LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/";

export function PlaceLists({
  info,
  counts,
  asked,
  onLists,
}: {
  info: MapDataInfo;
  /** The countries people are in, or null when PM couldn't count them. */
  counts: PeopleCountry[] | null;
  /** The country the window was opened on. */
  asked?: string;
  /** How things stand after a press here. */
  onLists: (now: MapDataInfo) => void;
}) {
  // A download can take minutes, so it holds up nothing else in the window: turning streaming off least.
  const [doing, setDoing] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [done, setDone] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const coming = info.listComing;
  const busy = doing !== null || coming !== null;

  async function press({ name, title, here }: PlaceListRow) {
    if (busy) return;
    setDoing(name);
    setWrong(null);
    setDone("");
    let now: MapDataInfo | null;
    try {
      now = await (here ? deletePlaceList(name) : downloadPlaceList(name));
      if (alive.current) setDone(`${title}: ${here ? "deleted" : "downloaded"}.`);
    } catch (e) {
      if (alive.current) setWrong(String(e));
      now = await getMapData().catch(() => null);
    }
    if (!alive.current) return;
    if (now) onLists(now);
    setDoing(null);
  }

  const rows = placeRows(counts, info.lists, asked);

  return (
    <section>
      <SectionLabel as="h3">Place people on the map</SectionLabel>
      <p className="mt-2 text-xs text-ink3">
        PM works out where an address is on this computer, by lists of postcodes and towns, and
        sends the address to nobody. A list places someone by their postcode or their town, not at
        the door. Someone PM can&apos;t place by these lists isn&apos;t on the map, unless PM
        already knew where their address is.
      </p>
      <p className="mt-2 text-xs text-ink3">
        The lists come from GeoNames. It can see your internet address and which country&apos;s list
        you ask for, and it publishes nothing about what it keeps of that.
      </p>
      {counts === null && (
        <Callout size="md" className="mt-2">
          PM couldn&apos;t count which countries people are in. Close this window and open it again.
        </Callout>
      )}
      <ul className="mt-2 divide-y divide-border rounded-[var(--radius)] border border-border">
        {rows.map((row) => (
          <Row
            key={row.name}
            row={row}
            busy={busy}
            coming={coming === row.name || (doing === row.name && row.here === null)}
            onPress={() => void press(row)}
          />
        ))}
      </ul>
      {wrong && (
        <Callout size="md" className="mt-2">
          {wrong}
        </Callout>
      )}
      {/* A download can take minutes, and nothing else tells a screen reader that it is done. */}
      <VisuallyHidden>
        <span role="status" data-testid="place-list-done">
          {done}
        </span>
      </VisuallyHidden>
      <p className="mt-2 text-xs text-ink3">
        PM counted the people on this computer. Every vault here can use the lists, and they&apos;re
        in no backup.
      </p>
      <p className="mt-2 text-xs text-ink4">
        Lists: GeoNames,{" "}
        <a
          href={LICENCE_URL}
          target="_blank"
          rel="noreferrer"
          className="underline hover:text-ink2"
        >
          CC BY 4.0
        </a>
        . The one for the United Kingdom contains Royal Mail data © Royal Mail copyright and
        database right 2026.
      </p>
    </section>
  );
}

function Row({
  row,
  busy,
  coming,
  onPress,
}: {
  row: PlaceListRow;
  busy: boolean;
  coming: boolean;
  onPress: () => void;
}) {
  const here = row.here !== null;
  // Delete becomes Download under the pointer, and Download asks the network: each waits for itself.
  const toGet = useHold(!here);
  const toDelete = useHold(here);
  const cant = busy || (here ? toDelete : toGet);
  const does = coming ? "Downloading…" : here ? "Delete" : "Download";

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-48">
        <p className="break-words text-sm text-ink2">{row.title}</p>
        <p className="mt-0.5 text-xs text-ink3">{rowWords(row)}</p>
      </div>
      {/* One button for all, so whoever pressed it keeps the focus when it becomes the other. */}
      <Button
        size="sm"
        variant={here ? "tertiary" : "secondary"}
        aria-label={`${does}: ${row.title}`}
        aria-disabled={cant || undefined}
        className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={() => {
          if (!cant) onPress();
        }}
      >
        {does}
      </Button>
    </li>
  );
}
