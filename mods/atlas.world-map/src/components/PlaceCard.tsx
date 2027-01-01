// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The card of a pin: one place in full, or the list of a group's places, each of which leads to its own.

import { useId, useRef, type ReactNode } from "react";
import { Button } from "../../../../src/kit";
import { PRECISION_WORDS, labelOf, sinceOf, whoseWords, type Spot } from "../lib/people";
import type { MapEngine } from "../map/engine";
import { CloseIcon, PinIcon } from "./icons";
import { Passing, useWished, type Wish } from "./keyboard";
import { PlaceList, nameOf } from "./PlaceList";
import { say } from "../../../../src/kit/lib/words";

export function Card({
  title,
  wish,
  onClose,
  children,
}: {
  title: ReactNode;
  /** For the keyboard to go to it. */
  wish: Wish;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const card = useRef<HTMLElement>(null);
  useWished(wish, card);
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-labelledby={id}
      className="wm-panel pm-scrollbars pointer-events-auto max-h-full w-full max-w-sm overflow-y-auto rounded-[var(--radius)] border border-border2 bg-panel p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 id={id} className="pm-h2 min-w-0 break-words font-head text-lg text-ink">
          {title}
        </h2>
        <Button size="xs" className="shrink-0" aria-label={say("Close")} onClick={onClose}>
          <CloseIcon />
        </Button>
      </div>
      {children}
    </section>
  );
}

export function PlaceCard({
  spot,
  wish,
  engine,
  onGo,
  onOpenPerson,
  onBack,
  onClose,
}: {
  spot: Spot;
  wish: Wish;
  engine: () => MapEngine | null;
  /** There while there is a map to go anywhere on. */
  onGo?: () => void;
  onOpenPerson: () => void;
  /** Back to the group it was picked from, if it was. */
  onBack?: () => void;
  onClose: () => void;
}) {
  const since = sinceOf(spot);
  const text = spot.text.trim();
  return (
    <Card title={<bdi>{nameOf(spot)}</bdi>} wish={wish} onClose={onClose}>
      <p className="mt-1 flex items-start gap-1.5 text-sm text-ink2">
        <PinIcon shape={spot.kind} />
        <bdi className="min-w-0 break-words">{labelOf(spot)}</bdi>
      </p>
      {text !== "" && (
        <p className="mt-1 whitespace-pre-line break-words text-sm text-ink">
          <bdi>{text}</bdi>
        </p>
      )}
      {since !== null && <p className="mt-1 text-sm text-ink2">{since}</p>}
      {spot.position && (
        <p className="mt-1 text-xs text-ink2">{PRECISION_WORDS[spot.position.precision]}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={onOpenPerson}>
          {say("Open in People")}
        </Button>
        {onGo && (
          <Passing engine={engine}>
            <Button size="sm" onClick={onGo}>
              {say("Go there")}
            </Button>
          </Passing>
        )}
        {onBack && (
          <Passing engine={engine}>
            <Button size="sm" onClick={onBack}>
              {say("Back")}
            </Button>
          </Passing>
        )}
      </div>
    </Card>
  );
}

export function GroupCard({
  spots,
  after,
  wish,
  engine,
  onPick,
  onGo,
  onClose,
}: {
  spots: readonly Spot[];
  /** The number of the one whose card the person comes back from. */
  after: number | null;
  wish: Wish;
  engine: () => MapEngine | null;
  onPick: (spot: Spot) => void;
  /** There while there is a map to go anywhere on. */
  onGo?: () => void;
  onClose: () => void;
}) {
  return (
    <Card title={say("{spots} here", { spots: whoseWords(spots) })} wish={wish} onClose={onClose}>
      {/* Before the list, which may be long: it is what takes the group apart. */}
      {onGo && (
        <Passing engine={engine}>
          <Button size="sm" className="mt-2" onClick={onGo}>
            {say("Go there")}
          </Button>
        </Passing>
      )}
      <div className="mt-2">
        <PlaceList spots={spots} after={after} wish={wish} onPick={onPick} />
      </div>
    </Card>
  );
}
