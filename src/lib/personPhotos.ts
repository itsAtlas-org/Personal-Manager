// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The photos in the People list. A row knows only the number of its photo; the pictures are asked for
// once their rows are on the page, those of one moment together, and kept as long as the list is open.

import { useEffect, useState } from "react";
import { peoplePhotos } from "./ipc";

/** The most one question may name (`LIST_MAX` in people/photos.rs). */
const AT_ONCE = 200;
/** Pictures kept for rows that come back, about 4 KB each. */
const KEPT = 2000;

/** Asks for the small photo of somebody, by the number their row gave. */
export type PhotoShelf = (id: number, photo: string) => Promise<string | null>;

export function photoShelf(): PhotoShelf {
  const kept = new Map<string, Promise<string | null>>();
  let waiting: { id: number; photo: string; answer: (src: string | null) => void }[] = [];

  async function ask(rows: typeof waiting) {
    try {
      const found = new Map(await peoplePhotos(rows.map((r) => r.id)));
      for (const r of rows) r.answer(found.get(r.id) ?? null);
    } catch {
      // The initials stay, and a row drawn later asks again.
      for (const r of rows) {
        kept.delete(r.photo);
        r.answer(null);
      }
    }
  }

  function send() {
    const rows = waiting;
    waiting = [];
    for (let at = 0; at < rows.length; at += AT_ONCE) void ask(rows.slice(at, at + AT_ONCE));
  }

  return (id, photo) => {
    const had = kept.get(photo);
    if (had) return had;
    const coming = new Promise<string | null>((answer) => {
      if (waiting.length === 0) setTimeout(send);
      waiting.push({ id, photo, answer });
    });
    kept.set(photo, coming);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
    return coming;
  };
}

/** The picture behind a photo's number, or null while there is none to show. */
export function usePhoto(
  id: number,
  photo: string | null | undefined,
  load: PhotoShelf,
): string | null {
  const [shown, setShown] = useState<{ photo: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!photo) return;
    let here = true;
    void load(id, photo)
      .catch(() => null)
      .then((src) => {
        if (here) setShown({ photo, src });
      });
    return () => {
      here = false;
    };
  }, [id, photo, load]);
  // (A photo that changed is shown until the new one is here; another person's never is.)
  return photo && shown && shown.photo.split("@")[0] === photo.split("@")[0] ? shown.src : null;
}
