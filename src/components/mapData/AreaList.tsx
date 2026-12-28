// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Map areas" in PM's "Map data" window (#1269): each area the person downloaded, how it stands, and what
// can be done about it. One comes in at a time and the others wait, each for the part it was pressed for. A
// part that ended early goes on only when the person presses for the next one, and deleting asks once, about
// the area as PM finds it at that moment: what the question said goes with the answer, and PM deletes nothing
// when it finds something else. The folder of an area kept elsewhere is shown here and nowhere else: a mod
// never learns it.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { MapAreaInfo, MapAreaPlace } from "../../lib/types";
import { Button, ConfirmDialog, Progress, SectionLabel, VisuallyHidden } from "../ui";
import { AREA_IS, areaWords, deleteWords, folderWords, nextWords } from "./areaWords";
import { FocusHeir } from "./FocusHeir";
import { useHold } from "./useHold";

export function AreaList({
  areas,
  asking,
  busy,
  focusOn,
  wentWrong,
  onNext,
  onStop,
  onKeepHere,
  onLook,
  onDelete,
}: {
  areas: MapAreaInfo[];
  /** The form for one more is above, and says what an area is. */
  asking: boolean;
  /** Something the window asked for is on its way. */
  busy: boolean;
  /** The area that was just begun here: its button takes the focus Download had. */
  focusOn: string | null;
  /** Why the last press on one of these buttons didn't work. */
  wentWrong: ReactNode;
  onNext: (id: string) => void;
  /** Stop its download, or take it back while it waits. */
  onStop: (id: string) => void;
  /** Keep one that isn't whole yet in PM's own folder, not in the one chosen for it. `shown` is what its row
   *  said is in that one. */
  onKeepHere: (id: string, shown: MapAreaPlace) => void;
  /** Look again how the areas stand now. Null when that didn't work. */
  onLook: () => Promise<MapAreaInfo[] | null>;
  /** `shown` is where the question said its file is. */
  onDelete: (id: string, shown: MapAreaPlace) => Promise<void>;
}) {
  // The area as it stood when the question was worded, whatever is found of it since.
  const [deleting, setDeleting] = useState<MapAreaInfo | null>(null);

  async function ask(id: string) {
    const now = await onLook();
    setDeleting(now?.find((area) => area.id === id) ?? null);
  }

  const section = useRef<HTMLElement>(null);

  // Said to a screen reader when a download ends: it can take minutes, and nothing else tells it. The next one in
  // line may have begun by the next look, and ended too.
  const onTheirWay = areas.filter(({ state }) => state === "downloading" || state === "waiting");
  const going = onTheirWay.map(({ id }) => id).join(" ");
  const [was, setWas] = useState(going);
  const [ended, setEnded] = useState("");
  if (going !== was) {
    setWas(going);
    const left = was.split(" ").filter((id) => !going.split(" ").includes(id));
    const done = areas.filter(({ id }) => left.includes(id));
    setEnded(done.map((area) => `${area.name}: ${areaWords(area)}`).join(" "));
  }

  return (
    // Focusable, for when the row that had the focus goes.
    <section ref={section} tabIndex={-1} className="focus:outline-none">
      <SectionLabel as="h3">Map areas</SectionLabel>
      {!asking && (
        <p className="mt-2 text-xs text-ink3">
          {AREA_IS} To get another, go close to the place on the map and press Download there.
        </p>
      )}
      {wentWrong}
      <ul className="mt-2 divide-y divide-border rounded-[var(--radius)] border border-border">
        {areas.map((area) => (
          <Area
            key={area.id}
            area={area}
            busy={busy}
            list={section}
            focus={focusOn === area.id}
            onNext={() => onNext(area.id)}
            onStop={() => onStop(area.id)}
            onKeepHere={() => onKeepHere(area.id, area.place)}
            onDelete={() => void ask(area.id)}
          />
        ))}
      </ul>
      <VisuallyHidden>
        <span role="status" data-testid="map-area-ended">
          {ended}
        </span>
      </VisuallyHidden>
      <p className="mt-2 text-xs text-ink3">
        They work with streaming off too. Every vault on this computer can use them, and
        they&apos;re in no backup.
      </p>
      <p className="mt-1 text-xs text-ink3">
        A mod that shows the map sees which areas you have and what they are called, but not where
        you keep them.
      </p>
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete “${deleting?.name ?? ""}”?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        initialFocus="cancel"
        onConfirm={() => {
          if (deleting) void onDelete(deleting.id, deleting.place).then(() => setDeleting(null));
        }}
        onClose={() => setDeleting(null)}
      >
        {deleting && <p className="break-words">{deleteWords(deleting)}</p>}
      </ConfirmDialog>
    </section>
  );
}

function Area({
  area,
  busy,
  list,
  focus,
  onNext,
  onStop,
  onKeepHere,
  onDelete,
}: {
  area: MapAreaInfo;
  busy: boolean;
  /** All of the areas: where the focus goes when this row does. */
  list: RefObject<HTMLElement | null>;
  focus: boolean;
  onNext: () => void;
  onStop: () => void;
  onKeepHere: () => void;
  onDelete: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // Every row has this one, so it is where the focus goes when another of the row goes away.
  const deleteButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focus) (button.current ?? deleteButton.current)?.focus();
  }, [focus]);

  // Stop becomes "Download the next part" when a part ends by itself, maybe just as it is pressed.
  const going = area.state === "downloading";
  const waiting = area.state === "waiting";
  const held = useHold(!going && !waiting);
  const cant = busy || (!going && !waiting && held);
  const next = nextWords(area);
  const folder = folderWords(area);

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className="break-words text-sm text-ink2">{area.name}</p>
          <p className="mt-0.5 text-xs text-ink3">{areaWords(area)}</p>
          {folder && <p className="mt-0.5 break-words text-xs text-ink4">{folder}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {/* One button for all, so whoever pressed it keeps the focus when it becomes another. */}
          {(going || waiting || area.state === "partial") && (
            <FocusHeir heir={deleteButton} orElse={list}>
              <Button
                ref={button}
                size="sm"
                variant="secondary"
                aria-label={
                  going
                    ? `Stop downloading ${area.name}`
                    : waiting
                      ? `Cancel ${area.name}`
                      : `${next}: ${area.name}`
                }
                aria-disabled={cant || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={(e) => {
                  // The second half of a double-click on what stood here a moment ago isn't a Stop.
                  if (cant || e.detail > 1) return;
                  if (going || waiting) onStop();
                  else onNext();
                }}
              >
                {going ? "Stop" : waiting ? "Cancel" : next}
              </Button>
            </FocusHeir>
          )}
          {area.state === "partial" && area.folder !== null && (
            <FocusHeir heir={deleteButton}>
              <Button
                size="sm"
                variant="tertiary"
                aria-label={`Keep ${area.name} in PM's own folder`}
                aria-disabled={busy || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={() => {
                  if (!busy) onKeepHere();
                }}
              >
                Keep it in PM&apos;s own folder
              </Button>
            </FocusHeir>
          )}
          <Button
            ref={deleteButton}
            size="sm"
            variant="tertiary"
            aria-label={`Delete ${area.name}`}
            aria-disabled={busy || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => {
              if (!busy) onDelete();
            }}
          >
            Delete
          </Button>
        </div>
      </div>
      {going && (
        <>
          <Progress
            className="mt-2"
            label={`Downloading ${area.name}`}
            value={area.squares / area.of}
            valueText={`${area.squares} of ${area.of} squares`}
          />
          <p className="mt-1 text-xs text-ink3">
            This goes on when you close the window. Stop ends it, and so does closing PM.
          </p>
        </>
      )}
    </li>
  );
}
