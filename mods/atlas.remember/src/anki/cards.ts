// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Anki's notes as Remember's cards. A sentence with gaps stays one, a picture with hidden parts too, and two cards that
// are each other's other way round become one that is asked both ways. Whatever else a note makes comes in as it looks
// there: the words of its question and the words of its answer.

import { clip, tidyText } from "../recall/line";
import { GAPS_MOST } from "../recall/gaps";
import { pointOf, type Draft } from "../recall/store";
import { BACK_MOST, BOXES_MOST, FRONT_MOST, HOOK_MOST, TITLE_MOST } from "../recall/stored";
import { EARLY, morningIn } from "../recall/timing";
import type { Ask, AskKind, Box } from "../recall/types";
import type { Found, FoundCard } from "./found";
import { plainOf } from "./html";
import type { AnkiCard, AnkiFile, Note, NoteType } from "./package";
import { eachCloze, render, type Context } from "./template";

const DAY = 86_400_000;
/** After so many notes the page gets a moment to show how far it is. */
const AT_ONCE = 200;

interface Side {
  text: string;
  picture: string | null;
}

/** When it comes next, as Anki had planned it. Null for one that was never learnt there. */
export function askOf(card: AnkiCard, began: number, now: number): Ask | null {
  if (card.type < 2) return null;
  const isLost = card.type === 3;
  const days = Math.max(1, card.days);
  const due = isLost ? now : morningIn(began, card.due);
  const last = Math.min(now, isLost ? now : due - days * DAY);
  return {
    step: isLost ? 0 : EARLY,
    due,
    moved: null,
    missed: Math.max(0, card.lapses),
    trace: {
      // Without FSRS, what Anki knows is how long it waits, and how easy it is: 2.5 to begin with, 1.3 at the least.
      stability: Math.min(36_500, card.stability ?? days),
      difficulty: Math.min(10, Math.max(1, card.difficulty ?? 5 + ((2.5 - card.ease) / 1.2) * 5)),
      last,
      first: Math.min(last, card.id),
    },
  };
}

const COVER = /^image-occlusion:(rect|ellipse|polygon):(.*)$/s;
const share = (text: string | undefined): number => {
  const value = Number(text);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
};

/** The boxes of a picture, each with the number of its gap. */
export function boxesIn(text: string): { boxes: Box[]; all: boolean; gapOf: Map<number, number> } {
  const boxes: Box[] = [];
  const gapOf = new Map<number, number>();
  let all = false;
  eachCloze(text, ({ numbers, words, hint }) => {
    const [, shape, rest] = COVER.exec(hint === "" ? words : `${words}::${hint}`) ?? [];
    if (shape === undefined || boxes.length >= BOXES_MOST) return "";
    const said = new Map(
      rest.split(":").map((part): [string, string] => {
        const at = part.indexOf("=");
        return [part.slice(0, at), part.slice(at + 1)];
      }),
    );
    all ||= said.get("oi") === "1";
    let box = {
      x: share(said.get("left")),
      y: share(said.get("top")),
      w: share(said.get("width") ?? String(2 * Number(said.get("rx") ?? 0))),
      h: share(said.get("height") ?? String(2 * Number(said.get("ry") ?? 0))),
    };
    if (shape === "polygon") {
      const points = (said.get("points") ?? "")
        .split(" ")
        .map((point) => point.split(",").map(share))
        .filter((point) => point.length === 2);
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      if (points.length === 0) return "";
      const [x, y] = [Math.min(...xs), Math.min(...ys)];
      box = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    box.w = Math.min(box.w, 1 - box.x);
    box.h = Math.min(box.h, 1 - box.y);
    if (box.w <= 0 || box.h <= 0) return "";
    const n = boxes.length + 1;
    boxes.push({ n, ...box, label: "" });
    gapOf.set(n, numbers[0]);
    return "";
  });
  return { boxes, all, gapOf };
}

/** Signs that Remember's own gaps are written with. */
const OWN_SIGNS = /[[\]|#\n]/;

/** The sentence with its gaps as Remember writes them, or null for one it can't write: gaps in gaps, words of two gaps at
 *  once, or ones with a picture or its own signs in them. */
export function gapsOf(text: string): string | null {
  if (text.includes("[[") || text.length > BACK_MOST) return null;
  let isFine = true;
  const numbers = new Set<number>();
  const said = eachCloze(text, ({ numbers: of, words, hint }) => {
    if (of.length !== 1 || words.trim() === "" || OWN_SIGNS.test(words) || of[0] > 999) {
      isFine = false;
    }
    numbers.add(of[0]);
    const tip = hint.replace(/[[\]|#\n]/g, " ").trim();
    return `[[${of[0]}#${words.trim()}${tip === "" ? "" : `|${tip}`}]]`;
  });
  return isFine && numbers.size > 0 && numbers.size <= GAPS_MOST && said.length <= BACK_MOST
    ? said
    : null;
}

export interface Going {
  now: number;
  newId(): string;
  onProgress(done: number, all: number): void;
  stopped(): boolean;
}

/** Everything in it. Null when it was stopped on the way. */
export async function foundIn(file: AnkiFile, going: Going): Promise<Found | null> {
  const { collection } = file;
  const { types, notes, decks, began } = collection;
  const ids = new Map<string, string>();
  const pictures = new Map<string, string>();
  const left = { onlySound: 0, empty: 0, morePictures: 0, noPicture: 0, noSound: 0 };

  const idOf = (name: string): string => {
    const id = ids.get(name) ?? going.newId();
    ids.set(name, id);
    pictures.set(id, name);
    return id;
  };
  /** What a side shows, without what the other side shows already. */
  const sideOf = (html: string, without: Side | null): Side & { hasSound: boolean } => {
    const plain = plainOf(html);
    // As Remember keeps it, so that an empty one is known for one here.
    let text = tidyText(plain.text, BACK_MOST);
    if (without !== null && without.text !== "" && text !== without.text) {
      if (text.startsWith(`${without.text}\n`)) text = text.slice(without.text.length + 1);
    }
    const there = plain.pictures.filter((name) => file.has(name));
    const other = there.filter((name) => ids.get(name) !== (without?.picture ?? ""));
    if (there.length < plain.pictures.length) left.noPicture += 1;
    if (other.length > 1) left.morePictures += 1;
    return {
      text,
      picture: other[0] === undefined ? null : idOf(other[0]),
      hasSound: plain.hasSound,
    };
  };

  const pointsOf = (type: NoteType, fields: ReadonlyMap<string, string>, cards: AnkiCard[]) => {
    const sides = cards.flatMap((card) => {
      const template = type.isCloze
        ? type.templates[0]
        : type.templates.find(({ ord }) => ord === card.ord);
      if (template === undefined) return [];
      const context: Context = { fields, cloze: type.isCloze ? card.ord + 1 : null };
      const question = sideOf(render(template.question, context, false), null);
      const answer = sideOf(render(template.answer, context, true), question);
      const isBare = ({ text, picture }: Side) => text === "" && picture === null;
      const hasSound = question.hasSound || answer.hasSound;
      if (isBare(question) || isBare(answer)) {
        left[hasSound ? "onlySound" : "empty"] += 1;
        return [];
      }
      if (hasSound) left.noSound += 1;
      return [{ card, question, answer }];
    });
    const same = (a: Side, b: Side) => a.text === b.text && a.picture === b.picture;
    const made: { draft: Draft; of: [AskKind, AnkiCard][] }[] = [];
    while (sides.length > 0) {
      const one = sides.shift() as (typeof sides)[number];
      const at = sides.findIndex(
        ({ question, answer }) => same(question, one.answer) && same(answer, one.question),
      );
      const [other] = at < 0 ? [] : sides.splice(at, 1);
      made.push({
        draft: pointOf({
          front: clip(one.question.text, FRONT_MOST),
          back: clip(one.answer.text, BACK_MOST),
          both: other !== undefined,
          frontPicture: one.question.picture,
          backPicture: one.answer.picture,
        }),
        of: [
          ["back", one.card],
          ...(other === undefined ? [] : [["front", other.card] as [AskKind, AnkiCard]]),
        ],
      });
    }
    return made;
  };

  const hiddenOf = (note: Note, cards: AnkiCard[]) => {
    const [covers, picture, title = "", ...more] = note.fields;
    const { boxes, all, gapOf } = boxesIn(covers ?? "");
    const name = plainOf(picture ?? "").pictures.find((one) => file.has(one));
    if (name === undefined || boxes.length === 0) return null;
    const draft: Draft = {
      kind: "hidden",
      title: clip(plainOf(title).text, FRONT_MOST),
      picture: idOf(name),
      boxes,
      all,
      hook: clip(
        more
          .map((text) => plainOf(text).text)
          .filter((text) => text !== "")
          .join("\n"),
        HOOK_MOST,
      ),
    };
    const of = boxes.flatMap(({ n }): [AskKind, AnkiCard][] => {
      const card = cards.find(({ ord }) => ord + 1 === gapOf.get(n));
      return card === undefined ? [] : [[`box-${n}`, card]];
    });
    return { draft, of };
  };

  const gapOf = (type: NoteType, fields: ReadonlyMap<string, string>, cards: AnkiCard[]) => {
    const [template] = type.templates;
    if (template === undefined) return null;
    // The gaps stay as Anki wrote them until the words are out of the HTML.
    const question = template.question.replace(/\{\{[^{}]*cloze:([^{}:]+)\}\}/g, "{{$1}}");
    const plain = plainOf(render(question, { fields, cloze: null }, false));
    const text = gapsOf(plain.text);
    if (text === null) return null;
    const without = new Map(
      Array.from(fields, ([name, html]) => [name, /\{\{c\d/.test(html) ? "" : html]),
    );
    const extra = plainOf(render(template.answer, { fields: without, cloze: null }, true));
    // A picture that only the answer has would give it away beside the question.
    const shown = plain.pictures.filter((name) => file.has(name));
    if (extra.pictures.some((name) => file.has(name) && !shown.includes(name))) return null;
    const said = new Set(plain.text.split("\n"));
    const hook = extra.text
      .split("\n")
      .filter((line) => line !== "" && !said.has(line))
      .join("\n");
    if (plain.pictures.length > shown.length) left.noPicture += 1;
    if (shown.length > 1) left.morePictures += 1;
    if (plain.hasSound || extra.hasSound) left.noSound += 1;
    const draft: Draft = {
      kind: "gap",
      text,
      hook: clip(hook, HOOK_MOST),
      picture: shown[0] === undefined ? null : idOf(shown[0]),
    };
    return { draft, of: cards.map((card): [AskKind, AnkiCard] => [`gap-${card.ord + 1}`, card]) };
  };

  const cardsOf = new Map<number, AnkiCard[]>();
  for (const card of collection.cards) {
    const these = cardsOf.get(card.note);
    if (these === undefined) cardsOf.set(card.note, [card]);
    else these.push(card);
  }

  const sets = new Map<number, FoundCard[]>();
  let done = 0;
  for (const [id, some] of cardsOf) {
    done += 1;
    if (done % AT_ONCE === 0) {
      going.onProgress(done, cardsOf.size);
      await new Promise((go) => setTimeout(go));
      if (going.stopped()) return null;
    }
    const note = notes.get(id);
    const type = note === undefined ? undefined : types.get(note.type);
    if (note === undefined || type === undefined) continue;
    const cards = some.sort((a, b) => a.ord - b.ord);
    const fields = new Map(type.fields.map((name, at) => [name, note.fields[at] ?? ""]));
    fields.set("Tags", note.tags);
    fields.set("Type", type.name);
    fields.set("Deck", decks.get(cards[0].deck) ?? "");
    const whole = type.isOcclusion
      ? hiddenOf(note, cards)
      : type.isCloze
        ? gapOf(type, fields, cards)
        : null;
    const made = whole !== null ? [whole] : type.isOcclusion ? [] : pointsOf(type, fields, cards);
    if (made.length === 0 && type.isOcclusion) left.noPicture += 1;
    const into = sets.get(cards[0].deck) ?? [];
    sets.set(cards[0].deck, into);
    for (const { draft, of } of made) {
      const asks = of.flatMap(([kind, card]) => {
        const ask = askOf(card, began, going.now);
        return ask === null ? [] : [[kind, ask]];
      });
      into.push({
        draft,
        stopped: of.length > 0 && of.every(([, { isSuspended }]) => isSuspended),
        asks: Object.fromEntries(asks) as FoundCard["asks"],
      });
    }
  }
  const named = Array.from(sets, ([id, cards]) => ({
    title: clip((decks.get(id) ?? "").split("::").join(": ") || "Anki", TITLE_MOST),
    cards,
  }));
  return {
    sets: named
      .filter(({ cards }) => cards.length > 0)
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })),
    pictures,
    ...left,
  };
}
