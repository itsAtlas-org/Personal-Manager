// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pictures in PM's own documents: what one is in the Markdown, adding one, and fetching it to draw it.
//
// The file is in the vault's `pictures` folder, named after its own bytes (src-tauri/src/pictures.rs), and
// the document points at it the ordinary way, `![what it shows](pictures/<name>.png)`, with the width it is
// drawn at after a bar: `![what it shows|320](…)`. Only exactly that is one of PM's pictures. Any other
// image in a document (an address on the web, a file beside it) stays the Markdown it is, and nothing is
// fetched for it.

import { useEffect, useState } from "react";

import { say } from "../kit/lib/words";
import { addDocumentPicture, addDocumentPictureFile, readDocumentPicture } from "./ipc";

// --- what it is in the Markdown ------------------------------------------------------------------------

export interface Picture {
  /** The file's name in the vault's folder. */
  name: string;
  /** What it shows, in words. */
  alt: string;
  /** How wide it is drawn, in pixels at normal zoom. Null is its own size. */
  width: number | null;
}

const NAME = "[0-9a-f]{32}\\.(?:png|jpg|gif|webp)";
const WHOLE = new RegExp(
  `^!\\[([^[\\]\\\\|<>&\`\\n]*)(?:\\|([1-9]\\d{1,3}))?\\]\\(pictures/(${NAME})\\)$`,
);
const ADDRESS = new RegExp(`^pictures/(${NAME})$`);

/** The narrowest and the widest a picture can be drawn, as the Markdown can say it. */
export const NARROWEST = 24;
export const WIDEST = 9999;

/** The picture an image's address in the Markdown is of, if it is one of PM's own. */
export const pictureAt = (address: string): string | null => ADDRESS.exec(address)?.[1] ?? null;

/** The picture `md` is, written exactly the way PM writes one. */
export function pictureIn(md: string): Picture | null {
  const [, alt, width, name] = WHOLE.exec(md) ?? [];
  return name ? { name, alt, width: width ? Number(width) : null } : null;
}

/** An image's words as the reader has them, apart from its width. */
export function altAndWidth(words: string): Pick<Picture, "alt" | "width"> {
  const [, alt, width] = /^(.*)\|([1-9]\d{1,3})$/s.exec(words) ?? [null, words, null];
  return { alt: alt!, width: width ? Number(width) : null };
}

/** Words that can stand between an image's brackets as they are. */
export const plainAlt = (words: string): string =>
  words
    .replace(/[[\]\\|<>&`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);

export const pictureMarkdown = ({ name, alt, width }: Picture): string =>
  `![${alt}${width ? `|${width}` : ""}](pictures/${name})`;

// --- adding --------------------------------------------------------------------------------------------

/** The endings the kinds PM shows have, for the system's own dialog. */
export const PICTURE_ENDINGS = ["png", "jpg", "jpeg", "gif", "webp"];

const UNKNOWN = say(
  "PM can add PNG, JPEG, GIF and WebP pictures to a document. What you chose is none of these.",
);
const TOO_LARGE = say("That picture is over 25 MB, which is the most PM keeps in a document.");

const isImage = (type: string): boolean => type.startsWith("image/");

/** The pictures of a paste that has no words, and null for one that has: what Word and Excel copy has a
 *  picture of the words beside them. */
export function picturesPasted(from: DataTransfer | null): Promise<Blob[]> | null {
  if (!from || from.getData("text/plain")) return null;
  const files = Array.from(from.files ?? []).filter((file) => isImage(file.type));
  // PM's web view on Linux leaves a picture out of the event, and gives it to who asks the clipboard.
  return files.length ? Promise.resolve(files) : picturesOnClipboard();
}

async function picturesOnClipboard(): Promise<Blob[]> {
  const items = (await navigator.clipboard?.read?.().catch(() => [])) ?? [];
  const found = items.map((item) => {
    const type = item.types.find(isImage);
    return type ? item.getType(type).catch(() => null) : null;
  });
  return (await Promise.all(found)).filter((blob) => blob != null);
}

function base64Of(file: Blob): Promise<string> {
  return new Promise((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done((reader.result as string).replace(/^[^,]*,/, ""));
    reader.onerror = () => failed(reader.error ?? new Error("unreadable"));
    reader.readAsDataURL(file);
  });
}

/** Keep these in the vault: what the clipboard has, or paths that were chosen or dropped. What couldn't be
 *  kept is left out, and `refused` says why. */
export async function addPictures(
  from: readonly (Blob | string)[],
): Promise<{ names: string[]; refused: string | null }> {
  const names: string[] = [];
  let refused: string | null = null;
  for (const one of from) {
    try {
      const added =
        typeof one === "string"
          ? await addDocumentPictureFile(one)
          : await addDocumentPicture(await base64Of(one));
      if (added.status === "kept") names.push(added.name);
      else refused = added.status === "too_large" ? TOO_LARGE : UNKNOWN;
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
  }
  return { names, refused };
}

// --- drawing -------------------------------------------------------------------------------------------

interface Held {
  uses: number;
  url: Promise<string | null>;
}

const held = new Map<string, Held>();

/** Undo, or a paragraph that is drawn again, asks for the same picture a moment after it was let go. */
const LET_GO_AFTER_MS = 10_000;

async function fetched(name: string): Promise<string | null> {
  const picture = await readDocumentPicture(name);
  if (!picture) return null;
  const bytes = Uint8Array.from(atob(picture.base64), (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: picture.mime }));
}

/** The address a picture of the vault can be drawn from, for as long as it is held: call what comes back
 *  once it is no longer shown. `done` gets null when the vault has no such picture. */
export function holdPicture(name: string, done: (url: string | null) => void): () => void {
  let one = held.get(name);
  if (!one) {
    one = { uses: 0, url: fetched(name).catch(() => null) };
    held.set(name, one);
  }
  const mine = one;
  mine.uses++;
  let wanted = true;
  void mine.url.then((url) => {
    // One that wasn't there is looked for again the next time.
    if (!url && held.get(name) === mine) held.delete(name);
    if (wanted) done(url);
  });
  return () => {
    if (!wanted) return;
    wanted = false;
    mine.uses--;
    setTimeout(() => {
      if (mine.uses || held.get(name) !== mine) return;
      held.delete(name);
      void mine.url.then((url) => url && URL.revokeObjectURL(url));
    }, LET_GO_AFTER_MS);
  };
}

/** The same for a component: undefined while it is being fetched. */
export function usePicture(name: string): string | null | undefined {
  const [got, setGot] = useState<{ name: string; url: string | null }>();
  useEffect(() => holdPicture(name, (url) => setGot({ name, url })), [name]);
  return got?.name === name ? got.url : undefined;
}

/** What stands in the place of a picture the vault doesn't have. */
export const missingPicture = (alt: string): string =>
  alt ? say("Picture not found: {alt}", { alt }) : say("Picture not found");
