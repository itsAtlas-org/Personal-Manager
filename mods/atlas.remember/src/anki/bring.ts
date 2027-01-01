// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Taking in what was found: the pictures first, each made small, then the cards. When it is stopped, or the page goes in
// the middle of it, no card is half there.

import { PmError } from "../lib/pm";
import { beginPictures, dropLeft, endPictures, keepPicture, shrink } from "../recall/pictures";
import type { Draft, RememberStore } from "../recall/store";
import type { FoundSet } from "./found";
import type { AnkiFile } from "./package";

/** PM gives a mod 50 MB. So much of it may the pictures of one import take, before they are written as letters. */
const ALL_PICTURES = 30_000_000;

const KINDS: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
};
const kindOf = (name: string): string =>
  KINDS[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "image/png";

const picturesIn = (draft: Draft): string[] =>
  (draft.kind === "point"
    ? [draft.frontPicture, draft.backPicture]
    : draft.kind === "steps"
      ? []
      : [draft.picture]
  ).filter((id) => id !== null);

/** The card without the pictures that couldn't be kept, or null when nothing is left to ask. */
function withoutLost(draft: Draft, lost: ReadonlySet<string>): Draft | null {
  const left = (id: string | null) => (id !== null && lost.has(id) ? null : id);
  if (draft.kind === "hidden") return lost.has(draft.picture) ? null : draft;
  if (draft.kind === "gap") return { ...draft, picture: left(draft.picture) };
  if (draft.kind === "steps") return draft;
  const [frontPicture, backPicture] = [left(draft.frontPicture), left(draft.backPicture)];
  const isBare =
    (draft.front === "" && frontPicture === null) || (draft.back === "" && backPicture === null);
  return isBare ? null : { ...draft, frontPicture, backPicture };
}

export interface Taken {
  cards: number;
  /** Pictures that couldn't be opened, or had no room. */
  lost: number;
}

/** Take the sets in. Null when it was stopped: nothing is kept then. */
export async function bring(
  store: RememberStore,
  sets: readonly FoundSet[],
  file: AnkiFile | null,
  names: ReadonlyMap<string, string>,
  going: { stopped(): boolean; onProgress(done: number, all: number): void },
): Promise<Taken | null> {
  const ids = [
    ...new Set(sets.flatMap(({ cards }) => cards.flatMap(({ draft }) => picturesIn(draft)))),
  ];
  const lost = new Set<string>();
  if (ids.length > 0 && file !== null) {
    await beginPictures(ids, store.isShown);
    const most = ALL_PICTURES / ids.length;
    let isFull = false;
    for (const [at, id] of ids.entries()) {
      if (going.stopped()) {
        await dropLeft(store.isShown);
        return null;
      }
      going.onProgress(at, ids.length);
      const name = names.get(id) ?? "";
      const bytes = isFull ? null : await file.media(name);
      try {
        if (bytes === null) lost.add(id);
        else await keepPicture(id, await shrink(new Blob([bytes], { type: kindOf(name) }), most));
      } catch (error) {
        lost.add(id);
        // PM has no more room, or is gone: the next ones needn't be tried.
        if (error instanceof PmError) isFull = true;
      }
    }
  }
  const cards = store.bring(
    sets.map(({ title, cards }) => ({
      title,
      cards: cards.flatMap((card) => {
        const draft = withoutLost(card.draft, lost);
        return draft === null ? [] : [{ ...card, draft }];
      }),
    })),
  );
  if (ids.length > 0 && file !== null) {
    await store.idle();
    await endPictures();
  }
  return { cards, lost: lost.size };
}
