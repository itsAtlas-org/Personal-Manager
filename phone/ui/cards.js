// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A note of this page is a card of the Pinboard (src-tauri/src/phone/board.rs). The Pinboard writes a note as
// lines with a sign in front (mods/atlas.pinboard, notesMarkdown.ts): `[] ` a box, `[x] ` a ticked one, `. ` a
// point. Here a note that is nothing but boxes is a list, and any other is its words.

const COLOR = {
  sage: "st-quick",
  coral: "st-due",
  amber: "st-look",
  stone: "st-track",
  teal: "st-part",
};
const NAMED = Object.fromEntries(Object.entries(COLOR).map(([k, v]) => [v, k]));
const KIND = { note: "text", folder: "folder", timeline: "dates", tasklist: "tasks" };

const BOX = /^\[([ xX]?)\] (.*)$/;
const toText = (n) =>
  n.k === "list"
    ? n.items.map(([s, on]) => `[${on ? "x" : ""}] ${s.replace(/\n/g, " ")}`).join("\n")
    : (n.txt ?? "").replace(/^(\s*)•\s?/gm, "$1. ");

/** What the two devices share of a note, as it goes to the engine. */
export function says(n) {
  const all = { title: n.h || null, in: n.in || null, color: COLOR[n.c] ?? null };
  if (n.k === "text" || n.k === "list") all.text = toText(n);
  return all;
}
/** `wait`: somebody spoke it, and it isn't known to be the person's yet. `voice`: PM knew their voice in it. */
const OWN = ["fresh", "mic", "rem", "pos", "wait", "voice"];
/** What only this phone knows of it. */
export function own(n) {
  const mine = {};
  for (const k of OWN) if (n[k]) mine[k] = n[k];
  if (n.then) Object.assign(mine, { was: n.at, then: n.then });
  return mine;
}
/** The properties in which `now` differs from `before`, or nothing. */
export function differ(now, before = {}) {
  const list = Object.entries(now).filter(([k, v]) => v !== before[k]);
  return list.length ? Object.fromEntries(list) : null;
}

/** A card of the engine as a note of this page. */
export function noteOf({ id, in: held, card, at, own: mine, whose }) {
  const n = { id, k: KIND[card.kind] ?? "other", c: NAMED[card.color] ?? "none" };
  if (card.title) n.h = card.title;
  if (held) n.in = held;
  if (n.k === "text") {
    const lines = (card.text ?? "").split("\n");
    const boxes = lines.filter((x) => x.trim()).map((x) => BOX.exec(x));
    if (boxes.length && boxes.every(Boolean)) {
      n.k = "list";
      n.items = boxes.map(([, on, s]) => [s, on.trim() ? 1 : 0]);
    } else n.txt = (card.text ?? "").replace(/^(\s*)\. /gm, "$1• ");
  }
  if (n.k === "dates")
    n.dates = (card.items ?? [])
      .map((x) => [x.date, x.label])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (card.project) n.project = card.project;
  if (card.rect) n.spot = card.rect.y * 1000 + card.rect.x;
  const { was, then, ...rest } = mine ?? {};
  Object.assign(n, rest);
  // What the engine makes of the voice in it. The page is told, and says it to nobody.
  if (whose) n.whose = whose;
  n.at = Date.parse(at) || 0;
  // A note from before there was a board on this phone: it became a card long after it was written.
  if (then && then === at) Object.assign(n, { at: was, then });
  n.said = says(n);
  n.mine = JSON.stringify(own(n));
  return n;
}

/**
 * Put a card that changed somewhere else into the note that is on the screen. What was changed here and isn't
 * told yet stays as it is here.
 */
export function take(n, card) {
  const fresh = noteOf(card);
  const here = differ(says(n), n.said) ?? {};
  if ("text" in here) for (const k of ["k", "txt", "items"]) fresh[k] = n[k];
  if ("title" in here) fresh.h = n.h;
  if ("color" in here) fresh.c = n.c;
  if ("in" in here) fresh.in = n.in;
  if (JSON.stringify(own(n)) !== n.mine) for (const k of OWN) fresh[k] = n[k];
  for (const k of Object.keys(n)) if (fresh[k] === undefined) delete n[k];
  return Object.assign(n, fresh);
}

/** A line as it reads, without the signs that make a word bold or a link. */
export const plain = (s) =>
  s
    .replace(/^\s*#{1,6} /, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*)[*_](?!\w)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1");
/** A note's lines for its card: `[sign, words]`, where the sign is `box`, `done`, `head` or nothing. */
export function lines(txt) {
  const out = [];
  for (const line of txt.split("\n")) {
    if (/^\s*\|?[\s:|-]*-{2,}[\s:|-]*$/.test(line) && line.includes("|")) continue;
    const box = BOX.exec(line.trimStart());
    if (box) out.push([box[1].trim() ? "done" : "box", plain(box[2])]);
    else if (/^\s*#{1,6} /.test(line)) out.push(["head", plain(line)]);
    else if (/^\s*\|.*\|\s*$/.test(line))
      out.push([
        "",
        plain(
          line
            .trim()
            .slice(1, -1)
            .split("|")
            .map((x) => x.trim())
            .join(" · "),
        ),
      ]);
    else out.push(["", plain(line)]);
  }
  return out;
}
