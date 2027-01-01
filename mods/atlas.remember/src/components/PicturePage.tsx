// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A picture with hidden parts: choose one, draw a box over each part with the mouse or put one there with a button and
// move it with the arrow keys, and write what is under it. Each box is a question.

import { useRef, useState } from "react";
import { Button, Input, cn } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { tidyText } from "../recall/line";
import type { RememberStore } from "../recall/store";
import { BOXES_MOST, FRONT_MOST, HOOK_MOST, STEP_MOST } from "../recall/stored";
import type { Box, Hidden, Item } from "../recall/types";
import { Choice } from "./Choice";
import { Field } from "./Field";
import { ItemList } from "./ItemList";
import { Canvas, placeOf } from "./Picture";
import { ChoosePicture } from "./PictureField";
import { SetChoice, useChosenSet } from "./SetChoice";
import { TextBox } from "./TextBox";
import { useRemember } from "./useRemember";

/** A box smaller than this was a click. */
const LEAST = 0.01;
/** So far an arrow key moves it, as a share of the picture. */
const STEP = 0.01;

const within = (value: number, most = 1): number => Math.min(Math.max(value, 0), most);

/** From one corner to the other, whichever way it was drawn. */
const between = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});

/** One put somewhere else, or made bigger, and still in the picture. */
function moved(box: Box, key: string, bigger: boolean): Box | null {
  const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (way === undefined) return null;
  const [dx, dy] = way.map((one) => one * STEP);
  return bigger
    ? {
        ...box,
        w: Math.max(LEAST, within(box.w + dx, 1 - box.x)),
        h: Math.max(LEAST, within(box.h + dy, 1 - box.y)),
      }
    : { ...box, x: within(box.x + dx, 1 - box.w), y: within(box.y + dy, 1 - box.h) };
}

function Boxes({
  picture,
  boxes,
  on,
  onChange,
  onChoose,
}: {
  picture: string;
  boxes: readonly Box[];
  /** The number of the one that is chosen. */
  on: number | null;
  onChange: (boxes: Box[]) => void;
  onChoose: (n: number) => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null);
  const [to, setTo] = useState<{ x: number; y: number } | null>(null);
  const spot = ({ clientX, clientY }: React.PointerEvent) => {
    const { left, top, width, height } = (area.current as HTMLDivElement).getBoundingClientRect();
    return { x: within((clientX - left) / width), y: within((clientY - top) / height) };
  };
  const drawn = from !== null && to !== null ? between(from, to) : null;
  const end = () => {
    if (drawn !== null && drawn.w > LEAST && drawn.h > LEAST) {
      const n = nextNumber(boxes);
      onChange([...boxes, { n, ...drawn, label: "" }]);
      onChoose(n);
    }
    setFrom(null);
    setTo(null);
  };
  return (
    <Canvas id={picture} label={say("The picture you hide parts of")}>
      <div
        ref={area}
        className="absolute inset-0 cursor-crosshair touch-none"
        onPointerDown={(event) => {
          if (event.button !== 0 || boxes.length >= BOXES_MOST) return;
          if (event.target !== area.current) return;
          area.current?.setPointerCapture(event.pointerId);
          setFrom(spot(event));
        }}
        onPointerMove={(event) => {
          if (from !== null) setTo(spot(event));
        }}
        onPointerUp={end}
        onPointerCancel={() => {
          setFrom(null);
          setTo(null);
        }}
      >
        {boxes.map((box, at) => (
          <button
            key={box.n}
            type="button"
            aria-label={
              box.label === ""
                ? say("Part {n}", { n: at + 1 })
                : say("Part {n}: {label}", { n: at + 1, label: box.label })
            }
            aria-describedby="remember-box-keys"
            style={placeOf(box)}
            onClick={() => onChoose(box.n)}
            onKeyDown={(event) => {
              const next = moved(box, event.key, event.shiftKey);
              const isGone = event.key === "Delete" || event.key === "Backspace";
              if (next === null && !isGone) return;
              event.preventDefault();
              onChange(
                isGone
                  ? boxes.filter(({ n }) => n !== box.n)
                  : boxes.map((one) => (one === box && next !== null ? next : one)),
              );
            }}
            className={cn(
              "absolute flex items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border text-sm font-semibold",
              box.n === on
                ? "border-accent-ink bg-accent text-accent-ink"
                : "border-ink4 bg-surface text-ink2",
            )}
          >
            {at + 1}
          </button>
        ))}
        {drawn !== null && (
          <span
            style={placeOf(drawn)}
            className="pointer-events-none absolute rounded-[var(--radius-sm)] border-2 border-dashed border-accent"
          />
        )}
      </div>
    </Canvas>
  );
}

const nextNumber = (boxes: readonly Box[]): number => Math.max(0, ...boxes.map(({ n }) => n)) + 1;

const ONE_IN_THE_MIDDLE = { x: 0.4, y: 0.45, w: 0.2, h: 0.1 };

type Written = Pick<Hidden, "title" | "picture" | "boxes" | "all" | "hook">;

export function PicturePage({
  store,
  now,
  into,
  item,
  onInto,
  onEdit,
}: {
  store: RememberStore;
  now: number;
  into: string | null;
  /** The one being changed, or null for a new one. */
  item: Hidden | null;
  onInto: (deck: string) => void;
  /** Change another one, or with null, be done with this one. */
  onEdit: (item: Item | null) => void;
}) {
  const { decks } = useRemember(store);
  const deck = useChosenSet(decks, item === null ? into : ofItem(decks, item.id), now);
  const [written, setWritten] = useState<Written | null>(item);
  const [on, setOn] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const put = (some: Partial<Written>) =>
    setWritten((was) => (was === null ? null : { ...was, ...some }));
  const choose = (n: number) => {
    setOn(n);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLInputElement>(`[data-box="${n}"]`)?.focus(),
    );
  };
  const hidden = (deck?.items ?? []).filter(({ kind }) => kind === "hidden");
  const save = () => {
    setTried(true);
    if (written === null || written.boxes.length === 0) return;
    const draft = {
      kind: "hidden" as const,
      picture: written.picture,
      title: tidyText(written.title, FRONT_MOST),
      boxes: written.boxes.map((box) => ({ ...box, label: tidyText(box.label, STEP_MOST) })),
      all: written.all,
      hook: tidyText(written.hook, HOOK_MOST),
    };
    if (item !== null) {
      store.editCard(item.id, draft);
      onEdit(null);
      return;
    }
    if (!store.addCard(deck?.id ?? null, draft)) return;
    setSaved(true);
    setTried(false);
    setWritten(null);
  };
  const begin = (picture: string) => {
    setSaved(false);
    setTried(false);
    setWritten({ title: "", picture, boxes: [], all: false, hook: "" });
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-head text-2xl font-semibold text-ink">
          {item === null ? say("A picture with hidden parts") : say("Change the picture")}
        </h1>
        {item === null && (
          <SetChoice store={store} decks={decks} chosen={deck} now={now} onChange={onInto} />
        )}
      </div>
      {written === null ? (
        <section
          data-help="remember-pictures"
          className="space-y-3 rounded-[var(--radius)] border border-border bg-panel p-6"
        >
          <p role="status" className="max-w-prose text-sm text-ink2">
            {saved
              ? say("It is in the set, and its first question waits for you.")
              : say(
                  "Take a diagram, a map, a slide or a seating plan, and draw a box over each part you want to know. Each box becomes a question of its own.",
                )}
          </p>
          <ChoosePicture primary label={say("Choose a picture")} onChosen={begin} />
        </section>
      ) : (
        <form
          noValidate
          data-help="remember-pictures"
          className="grid gap-6 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="min-w-0 space-y-2">
            <Boxes
              picture={written.picture}
              boxes={written.boxes}
              on={on}
              onChange={(boxes) => put({ boxes })}
              onChoose={choose}
            />
            <p id="remember-box-keys" className="text-xs text-ink3">
              {say(
                "Draw a box over each part. With the keyboard, the arrow keys move a box, Shift with them makes it bigger or smaller, and Delete takes it away.",
              )}
            </p>
            <Button
              size="sm"
              type="button"
              disabled={written.boxes.length >= BOXES_MOST}
              onClick={() => {
                const n = nextNumber(written.boxes);
                put({ boxes: [...written.boxes, { n, ...ONE_IN_THE_MIDDLE, label: "" }] });
                setOn(n);
              }}
            >
              {say("Put a box in the middle")}
            </Button>
          </div>
          <div className="min-w-0 space-y-4">
            <Field label={say("What is asked?")}>
              {(field) => (
                <Input
                  {...field}
                  value={written.title}
                  maxLength={FRONT_MOST}
                  autoComplete="off"
                  placeholder={say("Parts of a plant cell")}
                  onChange={(event) => put({ title: event.target.value })}
                />
              )}
            </Field>
            {written.boxes.length === 0 ? (
              <p className={tried ? "text-sm text-st-due" : "text-sm text-ink3"}>
                {say("No box yet: draw one over a part of the picture.")}
              </p>
            ) : (
              <ol ref={list} className="space-y-2">
                {written.boxes.map((box, at) => (
                  <li key={box.n} className="flex items-center gap-2">
                    <span className="w-5 shrink-0 font-num text-sm text-ink2">{at + 1}</span>
                    <Input
                      data-box={box.n}
                      value={box.label}
                      maxLength={STEP_MOST}
                      autoComplete="off"
                      aria-label={say("What is under part {n}", { n: at + 1 })}
                      placeholder={say("What is under it")}
                      onFocus={() => setOn(box.n)}
                      onChange={({ target }) =>
                        put({
                          boxes: written.boxes.map((one) =>
                            one === box ? { ...box, label: target.value } : one,
                          ),
                        })
                      }
                    />
                    <Button
                      size="sm"
                      type="button"
                      variant="tertiary"
                      aria-label={say("Take part {n} away", { n: at + 1 })}
                      onClick={() => put({ boxes: written.boxes.filter((one) => one !== box) })}
                    >
                      {say("Remove")}
                    </Button>
                  </li>
                ))}
              </ol>
            )}
            <Choice
              kind="checkbox"
              checked={written.all}
              title={say("Keep the other parts hidden too")}
              about={say("Otherwise only the part that is asked is covered, and you see the rest.")}
              onChange={(event) => put({ all: event.target.checked })}
            />
            <Field label={say("What helps it stick?")}>
              {(field) => (
                <TextBox
                  {...field}
                  rows={2}
                  value={written.hook}
                  maxLength={HOOK_MOST}
                  onChange={(event) => put({ hook: event.target.value })}
                />
              )}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" type="submit">
                {written.boxes.length === 0
                  ? say("Save")
                  : sayCount(
                      written.boxes.length,
                      "Save, with {n} question",
                      "Save, with {n} questions",
                    )}
              </Button>
              <Button
                type="button"
                variant="tertiary"
                onClick={() => {
                  setWritten(null);
                  if (item !== null) onEdit(null);
                }}
              >
                {say("Cancel")}
              </Button>
              {item !== null && (
                <>
                  <Button
                    type="button"
                    onClick={() => {
                      store.stop(item.id, !item.stopped);
                      onEdit(null);
                    }}
                  >
                    {item.stopped ? say("Ask me again") : say("Stop asking")}
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => {
                      store.removeItem(item.id);
                      onEdit(null);
                    }}
                  >
                    {say("Delete")}
                  </Button>
                </>
              )}
            </div>
          </div>
        </form>
      )}
      {item === null && deck !== undefined && hidden.length > 0 && (
        <ItemList
          title={say("Pictures in this set")}
          deck={deck}
          items={hidden}
          store={store}
          now={now}
          onEditPicture={onEdit}
        />
      )}
    </div>
  );
}

const ofItem = (
  decks: readonly { id: string; items: readonly Item[] }[],
  id: string,
): string | null => decks.find(({ items }) => items.some((one) => one.id === id))?.id ?? null;
