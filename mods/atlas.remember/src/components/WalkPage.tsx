// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The memory walk of a set: its stops in their order, a form for the next one, and the walk itself.

import { useState } from "react";
import { Button, Input, Select } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { tidyLine, tidyText } from "../recall/line";
import { pointOf, type RememberStore } from "../recall/store";
import { BACK_MOST, FRONT_MOST, HOOK_MOST, PLACE_MOST } from "../recall/stored";
import type { Point } from "../recall/types";
import { freePlaces, stopsOf, unplaced, WAYS } from "../recall/walk";
import { Field } from "./Field";
import { CardDialog } from "./ItemDialog";
import { Canvas } from "./Picture";
import { PictureField } from "./PictureField";
import { SetChoice, useChosenSet } from "./SetChoice";
import { TextBox } from "./TextBox";
import { useRemember } from "./useRemember";

export function WalkPage({
  store,
  now,
  into,
  onInto,
  onWalk,
}: {
  store: RememberStore;
  now: number;
  into: string | null;
  onInto: (deck: string) => void;
  onWalk: (deck: string) => void;
}) {
  const { decks } = useRemember(store);
  const deck = useChosenSet(decks, into, now);
  const [wayId, setWayId] = useState(WAYS[0].id);
  const way = WAYS.find(({ id }) => id === wayId) ?? WAYS[0];
  const free = freePlaces(way, deck);
  /** Null while it is the next place of the way. */
  const [typed, setTyped] = useState<string | null>(null);
  const place = typed ?? free[0] ?? "";
  const [front, setFront] = useState("");
  const [hook, setHook] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [editing, setEditing] = useState<Point | null>(null);

  const stops = deck === undefined ? [] : stopsOf(deck);
  const others = deck === undefined ? [] : unplaced(deck);
  const add = () => {
    setTried(true);
    const stop = pointOf({
      front: tidyText(front, FRONT_MOST),
      back: "",
      hook: tidyText(hook, HOOK_MOST),
      place: tidyLine(place, PLACE_MOST),
      frontPicture: photo,
    });
    if (stop.front === "" || stop.place === "") return;
    if (!store.addCard(deck?.id ?? null, stop)) return;
    setTyped(null);
    setFront("");
    setHook("");
    setPhoto(null);
    setTried(false);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-head text-2xl font-semibold text-ink">{say("Memory walk")}</h1>
        <SetChoice store={store} decks={decks} chosen={deck} now={now} onChange={onInto} />
      </div>
      <section data-help="remember-walk" className="space-y-3">
        <p className="max-w-prose text-sm text-ink2">
          {say(
            "Put each point of a talk at a place you know by heart, as a picture that is hard to forget. To remember the talk, walk the way in your head.",
          )}
        </p>
        {stops.length > 1 && deck !== undefined && (
          <Button variant="primary" onClick={() => onWalk(deck.id)}>
            {say("Walk it now")}
          </Button>
        )}
      </section>
      {stops.length > 0 && (
        <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {stops.map((stop, at) => (
            <li
              key={stop.id}
              className="flex min-w-0 flex-col gap-2 rounded-[var(--radius)] border border-border bg-panel p-4"
            >
              <p className="text-xs text-ink3">{`${at + 1}. ${stop.place}`}</p>
              {stop.frontPicture !== null && (
                <Canvas id={stop.frontPicture} label={say("Your photo of this place")} low />
              )}
              <p className="whitespace-pre-line break-words text-sm font-medium text-ink">
                {stop.front}
              </p>
              {stop.hook !== "" && (
                <p className="whitespace-pre-line break-words text-sm text-ink2">{stop.hook}</p>
              )}
              <Button
                size="sm"
                className="mt-auto self-start"
                aria-label={say("Change {name}", { name: stop.place })}
                onClick={() => setEditing(stop)}
              >
                {say("Change")}
              </Button>
            </li>
          ))}
        </ol>
      )}
      <form
        noValidate
        className="max-w-xl space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <h2 className="font-head text-lg font-semibold text-ink">{say("Add a stop")}</h2>
        <Field
          label={say("Which way do you walk?")}
          about={say("It only suggests the next place. Call each place what you call it.")}
        >
          {(field) => (
            <Select
              {...field}
              value={way.id}
              onChange={(event) => {
                setWayId(event.target.value);
                setTyped(null);
              }}
            >
              {WAYS.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={say("Place")}
          fault={tried && place.trim() === "" ? say("Write where it stands.") : null}
        >
          {(field) => (
            <Input
              {...field}
              value={place}
              maxLength={PLACE_MOST}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={say("What do you want to remember there?")}
          fault={tried && front.trim() === "" ? say("Write what stands there.") : null}
        >
          {(field) => (
            <TextBox
              {...field}
              rows={2}
              value={front}
              maxLength={FRONT_MOST}
              placeholder={say("Repairs take three weeks")}
              onChange={(event) => setFront(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={say("The picture in your head")}
          about={say("The stranger it is, the better it stays.")}
        >
          {(field) => (
            <TextBox
              {...field}
              rows={2}
              value={hook}
              maxLength={HOOK_MOST}
              placeholder={say("A queue of bicycles blocks the door")}
              onChange={(event) => setHook(event.target.value)}
            />
          )}
        </Field>
        <PictureField
          add={say("Add your own photo of the place")}
          about={say("Your photo of this place")}
          id={photo}
          onChange={setPhoto}
        />
        <Button variant="primary" type="submit">
          {say("Add the stop")}
        </Button>
      </form>
      {deck !== undefined && others.length > 0 && free.length > 0 && (
        <section className="space-y-2">
          <p className="text-sm text-ink2">
            {say("This set has points that stand nowhere yet. They can take the next places.")}
          </p>
          <Button
            onClick={() => {
              others
                .slice(0, free.length)
                .forEach((point, at) =>
                  store.editCard(point.id, { ...pointOnly(point), place: free[at] }),
                );
            }}
          >
            {sayCount(
              Math.min(others.length, free.length),
              "Put {n} point on the way",
              "Put {n} points on the way",
            )}
          </Button>
        </section>
      )}
      {editing !== null && (
        <CardDialog
          item={editing}
          store={store}
          deck={deck?.id ?? null}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** What a point says, without what is known of it. */
const pointOnly = ({ front, back, both, hook, frontPicture, backPicture }: Point) =>
  pointOf({ front, back: back.slice(0, BACK_MOST), both, hook, frontPicture, backPicture });
