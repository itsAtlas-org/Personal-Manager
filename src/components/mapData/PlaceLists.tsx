// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Postcodes and towns" in PM's "Map data" window (#1269): the lists PM works out where an address is by, on
// this computer. They are no map, and the words say so beside them. They come for the whole world at once, so
// there is nothing to choose, and GeoNames doesn't hear which countries somebody knows people in. One press
// downloads what isn't here, and nothing else fetches any of it.

import { useEffect, useRef, useState, type RefObject } from "react";

import { deletePlaceLists, downloadPlaceLists, getMapData, stopPlaceLists } from "../../lib/ipc";
import type { MapDataInfo } from "../../lib/types";
import { Button, Callout, SectionLabel, VisuallyHidden } from "../ui";
import { FocusHeir } from "./FocusHeir";
import { missedWords, placeState, placeWords } from "./placeWords";
import { useHold } from "./useHold";
import { say, sayWith } from "../../kit/lib/words";

const LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/";
const OFF = "shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

/** What there is to say once none is on its way any more. */
const endedWords = (info: MapDataInfo) => [...missedWords(info), placeWords(info)].join(" ");

export function PlaceLists({
  info,
  section,
  onLists,
}: {
  info: MapDataInfo;
  /** For the window to go to it, when it was opened for them. */
  section: RefObject<HTMLElement | null>;
  /** How things stand after a press here. */
  onLists: (now: MapDataInfo) => void;
}) {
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

  const state = placeState(info);
  // Said to a screen reader when they are here or one didn't come: it takes minutes, and nothing else tells it.
  const [was, setWas] = useState(state);
  const [said, setSaid] = useState("");
  if (was !== state) {
    setWas(state);
    if (was === "coming") setSaid(endedWords(info));
  }

  const main = useRef<HTMLButtonElement>(null);
  // Stop becomes Delete when the last one arrives, maybe just as it is pressed, and Download appears with the
  // window.
  const toGet = useHold(state === "none" || state === "some");
  const toDelete = useHold(state === "all" || state === "some");
  const cantGet = busy || toGet;
  const cantDelete = busy || toDelete;

  /** Do one thing, and show how the lists stand after it. `after` is what to say of it when it worked. */
  async function change(
    what: () => Promise<MapDataInfo>,
    after: (now: MapDataInfo) => string = () => "",
  ) {
    setBusy(true);
    setWrong(null);
    // The same words as the last time are heard again only when they were gone in between.
    setSaid("");
    let now: MapDataInfo | null;
    let words = "";
    try {
      now = await what();
      words = after(now);
    } catch (e) {
      if (alive.current) setWrong(String(e));
      now = await getMapData().catch(() => null);
    }
    if (!alive.current) return;
    if (now) onLists(now);
    if (words) setSaid(words);
    setBusy(false);
  }

  const missed = state === "coming" ? [] : missedWords(info);

  return (
    // Focusable, for the window to begin at it.
    <section ref={section} tabIndex={-1} className="focus:outline-none">
      <SectionLabel as="h3">{say("Postcodes and towns")}</SectionLabel>
      <p className="mt-2 text-xs text-ink3">
        {say(
          "PM needs these lists to put people's pins on the map, also while you stream the map. They also tell PM which town a photo was taken in, so you can ask for it by the town. They cover the whole world, and they're no map themselves. Once they're here, both work without the internet.",
        )}
      </p>
      <p className="mt-2 text-xs text-ink3">
        {say(
          "PM works out where an address is on this computer, by these lists, and sends the address to nobody. They place someone by their postcode or their town, not at the door. Someone PM can't place by them isn't on the map, unless PM already knew where their address is.",
        )}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius)] border border-border px-4 py-3">
        <p className="min-w-0 flex-1 basis-48 text-sm text-ink2" data-testid="place-lists">
          {placeWords(info)}
        </p>
        {/* One button for what comes next, so whoever pressed it keeps the focus. */}
        {state === "coming" ? (
          <Button
            ref={main}
            key="main"
            size="sm"
            aria-label={say("Stop downloading the postcodes and towns")}
            aria-disabled={busy || undefined}
            className={OFF}
            onClick={() => {
              if (!busy) void change(stopPlaceLists);
            }}
          >
            {say("Stop")}
          </Button>
        ) : (
          state !== "all" && (
            <Button
              ref={main}
              key="main"
              size="sm"
              variant="primary"
              aria-label={
                state === "some"
                  ? say("Download the rest of the postcodes and towns")
                  : say("Download the postcodes and towns")
              }
              aria-disabled={cantGet || undefined}
              className={OFF}
              onClick={() => {
                // One can fail before PM has answered.
                const ended = (now: MapDataInfo) =>
                  now.listsComing.length > 0 ? "" : endedWords(now);
                if (!cantGet) void change(downloadPlaceLists, ended);
              }}
            >
              {state === "some" ? say("Download the rest") : say("Download")}
            </Button>
          )
        )}
        {(state === "all" || state === "some") && (
          <FocusHeir heir={main} orElse={section}>
            <Button
              size="sm"
              variant="tertiary"
              aria-label={say("Delete the postcodes and towns")}
              aria-disabled={cantDelete || undefined}
              className={OFF}
              onClick={() => {
                if (!cantDelete)
                  void change(deletePlaceLists, () => say("The postcodes and towns are deleted."));
              }}
            >
              {say("Delete")}
            </Button>
          </FocusHeir>
        )}
      </div>
      {missed.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-st-due">
          {missed.map((words) => (
            <li key={words}>{words}</li>
          ))}
        </ul>
      )}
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
      <p className="mt-3 text-xs text-ink3">
        {say(
          "They come from GeoNames, the whole world in one go. GeoNames can see your internet address and that you asked for them, and nothing of whom you know or where. It publishes nothing about what it keeps of that. Every vault on this computer can use them, and they're in no backup.",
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
