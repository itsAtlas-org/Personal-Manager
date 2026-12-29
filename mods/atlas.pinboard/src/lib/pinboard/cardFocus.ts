// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The keyboard's way round a board's cards (#1197). A board can hold a hundred cards, each with
// controls of its own, so Tab stops at ONE card: its tile, then what is in it, then on past the board.
// The arrow keys, Home and End go from card to card, in reading order (top to bottom, then left to
// right), so every card can be reached however the cards are laid out.
//
// It is used by each surface that draws cards (the board, a folder's board, a folder's grid), which
// marks each card with `data-widget-id` as a direct child of the element it hands the hook.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { Step } from "./grid";
import type { Rect } from "./types";

/** Alt and an arrow move a card a square, Shift and an arrow resize it from its bottom right corner. */
const MOVE_KEYS: Record<string, Step> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};
const RESIZE_KEYS: Record<string, Step> = {
  ArrowLeft: "narrower",
  ArrowRight: "wider",
  ArrowUp: "shorter",
  ArrowDown: "taller",
};

// Whether the last thing the person did was press a mouse button, not a key. Focus is moved for
// someone at the keyboard (into an opened folder, to a neighbour after a delete) and left where it is
// for someone with a mouse. Until a button is pressed it counts as the keyboard: a screen reader can
// press a control, or ask for its menu, without sending the page a key.
let byPress = false;

export const lastInputWasKey = () => !byPress;

/** Whether a card's menu was asked for without a mouse: by a key, or by a screen reader that sends
 *  none, whose request arrives from nowhere on the screen (0,0) even after a mouse was used. */
export const askedByKey = (e: { clientX: number; clientY: number }) =>
  lastInputWasKey() || (e.clientX === 0 && e.clientY === 0);

/** Mark a card that has focus because of a key, so the stylesheet keeps it on top while focus is
 *  anywhere in it: on its tile, or in what Enter went into. A press inside a card already raised
 *  leaves it raised, so a click never changes what lies over what. */
function markKeyFocus(e: FocusEvent<HTMLElement>) {
  const card = e.currentTarget;
  if (lastInputWasKey()) card.setAttribute("data-key-focus", "");
  else if (!card.contains(e.relatedTarget)) card.removeAttribute("data-key-focus");
}

/** Watch keys and presses for {@link lastInputWasKey}. On the window in the capture phase, so it is
 *  told before anything can stop the event (the context menu host takes the menu keys). The page's
 *  root is marked too, for the stylesheet: an engine counts focus given by script (a card after its
 *  menu) as the keyboard's, and would ring the card for someone using a mouse. */
export function useInputModality(): void {
  useEffect(() => {
    const note = (press: boolean) => {
      byPress = press;
      document.documentElement.toggleAttribute("data-by-mouse", press);
    };
    note(false);
    const onKey = () => note(false);
    const onPress = () => note(true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPress, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPress, true);
      note(false);
    };
  }, []);
}

/** Card ids as a person reads the board: by row, then across. */
export function readingOrder(cards: readonly { id: string; rect: Rect }[]): string[] {
  return [...cards]
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
    .map((card) => card.id);
}

/** The card to go to once `gone` has left: the next one that is still there in the order it was in,
 *  else the one before. */
export function neighbourOf(
  before: readonly string[],
  now: readonly string[],
  gone: string,
): string | null {
  const at = before.indexOf(gone);
  if (at < 0) return now[0] ?? null;
  const stayed = (id: string) => now.includes(id);
  return before.slice(at + 1).find(stayed) ?? before.slice(0, at).reverse().find(stayed) ?? null;
}

/** What a browser would stop at with Tab. */
const CONTROLS =
  'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]:not([contenteditable="false"])';

/** Take a card's controls out of the Tab order, or give them back as they were. */
function setAside(card: HTMLElement, aside: boolean) {
  for (const el of card.querySelectorAll<HTMLElement>(CONTROLS)) {
    // Never inside an editor's own text: the editor watches it and would redraw what was touched.
    // Nothing in there is a Tab stop.
    if (el.parentElement?.closest('[contenteditable="true"]')) continue;
    const now = el.getAttribute("tabindex");
    if (aside) {
      if (now === "-1") continue;
      el.dataset.tabWas = now ?? "";
      el.setAttribute("tabindex", "-1");
    } else if (el.dataset.tabWas !== undefined) {
      if (el.dataset.tabWas === "") el.removeAttribute("tabindex");
      else el.setAttribute("tabindex", el.dataset.tabWas);
      delete el.dataset.tabWas;
    }
  }
}

/** The card element of `id` among a surface's own cards (not those of a folder opened inside it). */
export function cardElement(surface: HTMLElement | null, id: string): HTMLElement | null {
  const cards = Array.from(surface?.children ?? []) as HTMLElement[];
  return cards.find((el) => el.dataset.widgetId === id) ?? null;
}

/** Move into a card from its tile, as a click on it would: a note's text, else the first field below
 *  the card's header, else the first control there, else its title. */
export function enterCard(card: HTMLElement): void {
  const below = (selector: string) =>
    Array.from(card.querySelectorAll<HTMLElement>(selector)).find(
      (el) => !el.closest("[data-card-header]"),
    );
  const target =
    card.querySelector<HTMLElement>(".ProseMirror, .cm-content") ??
    below('input:not([type="checkbox"]):not([type="radio"]), textarea, select') ??
    below("input, button") ??
    card.querySelector<HTMLElement>("input, button");
  target?.focus();
}

/** Focus went nowhere: to the page, off a removed element, or back to something around the surface (a
 *  dialog the surface sits in). */
function focusLost(surface: HTMLElement | null): boolean {
  const at = document.activeElement;
  return (
    !at ||
    at === document.body ||
    !at.isConnected ||
    (!!surface && at !== surface && at.contains(surface))
  );
}

export interface CardStops {
  /** Spread onto a card's element. `onEnter` is what Enter on the card does. */
  cardProps: (
    id: string,
    onEnter: (card: HTMLElement) => void,
  ) => {
    "data-widget-id": string;
    role: "group";
    tabIndex: number;
    /** Hears focus on the card and on anything in it. */
    onFocus: (e: FocusEvent<HTMLElement>) => void;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  };
  /** Focus card `id` once the change being made has been drawn (a card that moved, or a folder a card
   *  went into). */
  focusNext: (id: string) => void;
  /** Make card `id` the one Tab reaches, without moving focus to it (a card just added). Not while
   *  focus is in another card: Tab has to carry on from where the person is. */
  pick: (id: string) => void;
}

/**
 * One Tab stop for a surface's cards. `ids` are its cards in reading order; `drawn` changes when the
 * surface itself is replaced; `whenEmpty` is where focus goes when the last card is deleted from the
 * keyboard; `onStep` moves or resizes a card a square, on a surface where cards have a place of their own.
 */
export function useCardStops(
  surfaceRef: RefObject<HTMLElement | null>,
  ids: string[],
  {
    drawn,
    whenEmpty,
    onStep,
  }: {
    drawn?: string;
    whenEmpty?: () => HTMLElement | null | undefined;
    onStep?: (id: string, step: Step) => void;
  } = {},
): CardStops {
  const [picked, setPicked] = useState<string | null>(null);
  const stop = picked !== null && ids.includes(picked) ? picked : (ids[0] ?? null);
  const pending = useRef<string | null>(null);
  const before = useRef(ids);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const stepRef = useRef(onStep);
  stepRef.current = onStep;

  // The other cards' controls come out of the Tab order, and stay out as a card redraws them.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const apply = (card: Element) => {
      const id = (card as HTMLElement).dataset.widgetId;
      if (id !== undefined) setAside(card as HTMLElement, id !== stop);
    };
    Array.from(surface.children).forEach(apply);
    // Only the cards that changed: a note redraws as it is typed in, and a board holds many.
    const watch = new MutationObserver((changes) => {
      const cards = new Set<Element>();
      for (const { target, addedNodes } of changes) {
        if (target === surface) {
          for (const node of addedNodes) if (node instanceof Element) cards.add(node);
          continue;
        }
        let at = target as Node | null;
        while (at && at.parentNode !== surface) at = at.parentNode;
        if (at instanceof Element) cards.add(at);
      }
      cards.forEach(apply);
    });
    watch.observe(surface, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["tabindex", "contenteditable"],
    });
    return () => watch.disconnect();
  }, [surfaceRef, stop, drawn]);

  // After every change: put focus where it was asked for, or find the neighbour of a card that left.
  useEffect(() => {
    const was = before.current;
    before.current = ids;
    const wanted = pending.current;
    if (wanted !== null) {
      pending.current = null;
      const card = cardElement(surfaceRef.current, wanted);
      card?.focus();
      // Focus alone does not follow a card that had it already and stepped out of sight.
      card?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }
    if (picked === null || ids.includes(picked) || !was.includes(picked)) return;
    const next = neighbourOf(was, ids, picked);
    setPicked(next);
    if (!lastInputWasKey() || !focusLost(surfaceRef.current)) return;
    const el = next === null ? whenEmpty?.() : cardElement(surfaceRef.current, next);
    el?.focus();
  }, [ids, picked, surfaceRef, whenEmpty]);

  const onKeyDown = useCallback(
    (id: string, onEnter: (card: HTMLElement) => void, e: KeyboardEvent<HTMLElement>) => {
      // Only the card's own keys: inside it they belong to what has focus.
      if (e.target !== e.currentTarget || e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey) return;
      if (e.altKey || e.shiftKey) {
        const step =
          e.altKey && e.shiftKey ? undefined : (e.altKey ? MOVE_KEYS : RESIZE_KEYS)[e.key];
        if (!step || !stepRef.current) return;
        e.preventDefault();
        stepRef.current(id, step);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) onEnter(e.currentTarget);
        return;
      }
      const order = idsRef.current;
      const at = order.indexOf(id);
      const to =
        e.key === "ArrowRight" || e.key === "ArrowDown"
          ? at + 1
          : e.key === "ArrowLeft" || e.key === "ArrowUp"
            ? at - 1
            : e.key === "Home"
              ? 0
              : e.key === "End"
                ? order.length - 1
                : null;
      if (to === null) return;
      e.preventDefault();
      const next = order[to];
      if (next !== undefined) cardElement(surfaceRef.current, next)?.focus();
    },
    [surfaceRef],
  );

  const cardProps = useCallback<CardStops["cardProps"]>(
    (id, onEnter) => ({
      "data-widget-id": id,
      role: "group",
      tabIndex: id === stop ? 0 : -1,
      onFocus: (e) => {
        setPicked(id);
        markKeyFocus(e);
      },
      onKeyDown: (e) => onKeyDown(id, onEnter, e),
    }),
    [stop, onKeyDown],
  );

  const focusNext = useCallback((id: string) => {
    pending.current = id;
    setPicked(id);
  }, []);

  const pick = useCallback(
    (id: string) => {
      const at = document.activeElement;
      const inCard = at?.closest("[data-widget-id]");
      if (!inCard || !surfaceRef.current?.contains(inCard)) setPicked(id);
    },
    [surfaceRef],
  );

  return { cardProps, focusNext, pick };
}
