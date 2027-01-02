// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's saved places from Google Maps, in a window: how to get them out of Google, bringing the file in,
// finding one of them, and taking them all away again. It is also the way to them without a mouse.

import { useEffect, useMemo, useRef, useState, type FocusEvent } from "react";
import { Button, Callout, ConfirmDialog, Dialog, Input } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { sayCount, say } from "../../../../src/kit/lib/words";
import { PLACES_MOST, SavedError, listName, readSaved, type SavedPlace } from "../lib/saved";
import { OFFERED_MOST, offerSaved } from "../lib/offer";
import type { MapStore } from "../lib/store";
import { ROWS_AT_ONCE, onArrows } from "./PlaceList";
import { savedName } from "./SavedCard";

type Stage =
  | { is: "idle" }
  | { is: "busy" }
  | { is: "problem"; text: string }
  /** So many were brought in, had no position, and were too many. */
  | { is: "done"; found: number; unplaced: number; over: number };

const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

function Done({ found, unplaced, over }: { found: number; unplaced: number; over: number }) {
  return (
    <Callout tone="info">
      <p>
        {sayCount(found, "{n} place is on the map now.", "{n} places are on the map now.", {
          n: formatNumber(found),
        })}
      </p>
      {unplaced > 0 && (
        <p>
          {sayCount(
            unplaced,
            "{n} was left out: the file doesn't say where it is.",
            "{n} were left out: the file doesn't say where they are.",
            { n: formatNumber(unplaced) },
          )}
        </p>
      )}
      {over > 0 && (
        <p>
          {say("World Map keeps {most} places at most, so {over} of the last ones aren't there.", {
            most: formatNumber(PLACES_MOST),
            over: formatNumber(over),
          })}
        </p>
      )}
    </Callout>
  );
}

function HowTo() {
  return (
    <div className="space-y-2">
      <p>
        {say(
          "Google lets no app read the places you saved in Google Maps, but it gives them to you as a file. You bring that file in here, and it stays on your computer.",
        )}
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>{say("In your browser, go to takeout.google.com and sign in.")}</li>
        <li>{say("Press Deselect all, then tick Saved and Maps (your places).")}</li>
        <li>{say("Make the export as a .zip file. Google sends you a mail when it's ready.")}</li>
        <li>{say("Download it, and choose it here.")}</li>
      </ol>
      <p>
        {say(
          "This is a copy from that day. To bring it up to date, choose a new export: it takes the place of the lists that are in it.",
        )}
      </p>
    </div>
  );
}

/** The saved places whose name or list has all of the words in it; each leads to its place on the map. */
function Finder({
  places,
  onPick,
  onOffer,
}: {
  places: readonly SavedPlace[];
  onPick: (n: number) => void;
  onOffer: (places: readonly SavedPlace[]) => void;
}) {
  const [wanted, setWanted] = useState("");
  const [most, setMost] = useState(ROWS_AT_ONCE);
  /** The row the keyboard was on last: Tab stops there. */
  const [stop, setStop] = useState(0);
  const all = useMemo(
    () =>
      places
        .map((one, n) => ({ one, n, words: plain(`${one.name} ${listName(one.list)}`) }))
        .sort((a, b) => a.one.name.localeCompare(b.one.name)),
    [places],
  );
  const parts = plain(wanted).split(/\s+/).filter(Boolean);
  const found = all.filter(({ words }) => parts.every((part) => words.includes(part)));
  const rows = found.slice(0, most);
  const onFocus = ({ target, currentTarget }: FocusEvent<HTMLUListElement>) =>
    setStop([...currentTarget.querySelectorAll<HTMLElement>("button")].indexOf(target));
  return (
    <div className="space-y-2">
      <Input
        type="search"
        className="w-full"
        aria-label={say("Find a saved place")}
        placeholder={say("Find a saved place")}
        value={wanted}
        onChange={(event) => {
          setWanted(event.target.value);
          setMost(ROWS_AT_ONCE);
          setStop(0);
        }}
      />
      <p role="status" className="text-xs">
        {found.length === 0
          ? say("None of your saved places has that in its name.")
          : sayCount(found.length, "{n} place", "{n} places", { n: formatNumber(found.length) })}
      </p>
      {found.length > 0 && (
        <div className="space-y-1">
          <Button size="sm" onClick={() => onOffer(found.map(({ one }) => one))}>
            {say("Tell PM which are yours")}
          </Button>
          <p className="text-xs">
            {found.length > OFFERED_MOST
              ? say(
                  "PM shows the first {most} of them, and you tick the ones it should know by name. Search for fewer to see the others.",
                  { most: formatNumber(OFFERED_MOST) },
                )
              : say("PM shows these, and you tick the ones it should know by name.")}
          </p>
        </div>
      )}
      <ul className="flex flex-col" onKeyDown={onArrows} onFocus={onFocus}>
        {rows.map(({ one, n }, at) => (
          <li key={n}>
            <Button
              variant="tertiary"
              size="sm"
              className="wm-row w-full"
              tabIndex={at === Math.min(stop, rows.length - 1) ? 0 : -1}
              onClick={() => onPick(n)}
            >
              <span className="min-w-0 flex-1 text-left">
                <bdi className="block truncate text-sm text-ink">{savedName(one)}</bdi>
                <bdi className="block truncate text-xs text-ink2">{listName(one.list)}</bdi>
              </span>
            </Button>
          </li>
        ))}
      </ul>
      {found.length > most && (
        <Button size="xs" onClick={() => setMost(most + ROWS_AT_ONCE)}>
          {say("Show more ({x} left)", { x: formatNumber(found.length - most) })}
        </Button>
      )}
    </div>
  );
}

export function SavedDialog({
  store,
  places,
  onPick,
  onClose,
}: {
  store: MapStore;
  places: readonly SavedPlace[];
  /** Go to the place with this number. */
  onPick: (n: number) => void;
  onClose: () => void;
}) {
  const [stage, setStage] = useState<Stage>({ is: "idle" });
  const [isRemoving, setIsRemoving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  /** The window is still open. What is read after it has closed isn't kept. */
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  const isBusy = stage.is === "busy";

  const read = async (files: readonly File[]) => {
    setStage({ is: "busy" });
    let text = say("That file couldn't be read. Choose it again.");
    try {
      const { places: found, unplaced } = await readSaved(files);
      if (!isOpen.current) return;
      text = say("PM couldn't keep the places. Try again.");
      const over = await store.addSaved(found);
      if (isOpen.current) setStage({ is: "done", found: found.length, unplaced, over });
    } catch (error) {
      if (!isOpen.current) return;
      setStage({ is: "problem", text: error instanceof SavedError ? error.message : text });
    }
  };
  /** PM's window opens over this one. */
  const offer = async (some: readonly SavedPlace[]) => {
    const text = await offerSaved(some);
    if (isOpen.current) setStage(text === null ? { is: "idle" } : { is: "problem", text });
  };
  const remove = async () => {
    setStage({ is: "busy" });
    try {
      await store.removeSaved();
      setStage({ is: "idle" });
    } catch {
      setStage({ is: "problem", text: say("PM couldn't remove the places. Try again.") });
    }
    setIsRemoving(false);
  };

  return (
    <Dialog
      open
      // Its buttons stay in sight, however long the list is.
      chrome="bar"
      title={say("Your saved places from Google Maps")}
      onClose={onClose}
      className="max-h-full w-full max-w-lg"
      footer={
        <>
          {places.length > 0 && (
            <Button className="mr-auto" disabled={isBusy} onClick={() => setIsRemoving(true)}>
              {say("Remove all")}
            </Button>
          )}
          <Button
            variant={places.length > 0 ? "secondary" : "primary"}
            disabled={isBusy}
            onClick={() => input.current?.click()}
          >
            {isBusy ? say("Reading…") : say("Choose the file")}
          </Button>
        </>
      }
    >
      <input
        ref={input}
        type="file"
        multiple
        accept=".zip,.json,.csv,.tgz"
        aria-label={say("File to bring in")}
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file can be chosen again after this.
          event.target.value = "";
          if (files.length > 0) void read(files);
        }}
      />
      <div className="space-y-4 text-sm leading-relaxed text-ink2">
        <div role="status" className="empty:mb-0">
          {stage.is === "problem" && <Callout tone="danger">{stage.text}</Callout>}
          {stage.is === "done" && <Done {...stage} />}
        </div>
        {places.length > 0 ? (
          <Finder places={places} onPick={onPick} onOffer={(some) => void offer(some)} />
        ) : (
          <HowTo />
        )}
      </div>
      <ConfirmDialog
        open={isRemoving}
        title={say("Remove all saved places?")}
        confirmLabel={say("Remove all")}
        danger
        busy={isBusy}
        initialFocus="cancel"
        onConfirm={() => void remove()}
        onClose={() => setIsRemoving(false)}
      >
        <p className="mt-2 text-sm text-ink2">
          {say(
            "They go from World Map only. In Google Maps they stay as they are, and you can bring them in again.",
          )}
        </p>
      </ConfirmDialog>
    </Dialog>
  );
}
