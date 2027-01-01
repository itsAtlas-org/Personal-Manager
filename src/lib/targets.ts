// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a line of the briefing is about, and how a click on it is read (#1454).
//
// The model cites the short ids PM gave it. The backend looks each one up and writes a Markdown link to
// the thing itself (`assistant/cite.rs`, `Target::href`): an in-page address, `#pm-open/task/12`, which the
// Markdown boundary lets through as it does a chat answer's `#pm-cite-1`, and which does nothing on a
// surface that doesn't know it. So an address here is always one PM wrote, and it is still read strictly:
// anything that isn't exactly one of these forms opens nothing.

import { useEffect, type MouseEvent } from "react";
import { MOD_ID } from "./nav";

/** One thing of PM's that can be opened. */
export type Target =
  | { kind: "task"; id: number }
  | { kind: "project"; name: string }
  | { kind: "event"; id: string }
  | { kind: "milestone"; id: number; project: string }
  | { kind: "document"; id: number }
  | { kind: "chat"; id: number }
  | { kind: "person"; uid: string }
  | { kind: "mail"; id: number }
  /** A list in the Mail tab: all inboxes for what is new, or who waits for whom. */
  | { kind: "mails"; list: MailListName }
  /** A mail or an event of the person's own that is only at Google: its page there. */
  | { kind: "online"; url: string }
  /** A part of PM itself, as `lib/pmGuide` names it. */
  | { kind: "place"; at: string }
  /** Something in a mod, which the mod's own tab shows. */
  | { kind: "thing"; mod: string }
  /** An entry of PM's public list on GitHub: an issue or a pull request. */
  | { kind: "public"; number: number };

export type MailListName = "new" | "you" | "others";

export const TARGET_PREFIX = "#pm-open/";

/** A person's people `uid`: 32 lowercase hex characters (`people::new_ident`). */
export const PERSON_UID = /^[0-9a-f]{32}$/;

function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text) || null;
  } catch {
    return null;
  }
}

function rowId(text: string): number | null {
  const id = /^[1-9]\d*$/.test(text) ? Number(text) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** A page of Gmail's or Google Calendar's, as `google_live` lets through. */
function isAtGoogle(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const isPlain = url.protocol === "https:" && !url.username && !url.password && !url.port;
  const isThere =
    ["mail.google.com", "calendar.google.com"].includes(url.hostname) ||
    (url.hostname === "www.google.com" && url.pathname.startsWith("/calendar/"));
  return isPlain && isThere;
}

/** The thing an address stands for, or null when it isn't one of PM's. */
export function readTarget(href: string | null | undefined): Target | null {
  if (!href?.startsWith(TARGET_PREFIX)) return null;
  const [kind, first, second, ...more] = href.slice(TARGET_PREFIX.length).split("/");
  if (first === undefined || more.length > 0) return null;
  if (kind === "milestone") {
    const id = rowId(first);
    const project = second === undefined ? null : decoded(second);
    return id !== null && project !== null ? { kind, id, project } : null;
  }
  // A line of the log of another AI app's work: what opens is the log.
  if (kind === "work") {
    const id = rowId(first);
    return id !== null && /^[0-9a-f]{10}$/.test(second ?? "") ? { kind: "document", id } : null;
  }
  if (kind === "thing") {
    const mod = second === undefined ? null : decoded(second);
    return rowId(first) !== null && mod !== null && MOD_ID.test(mod) ? { kind, mod } : null;
  }
  if (second !== undefined) return null;
  if (kind === "task" || kind === "document" || kind === "chat" || kind === "mail") {
    const id = rowId(first);
    return id === null ? null : { kind, id };
  }
  if (kind === "public") {
    const number = rowId(first);
    return number === null ? null : { kind, number };
  }
  if (kind === "mails")
    return first === "new" || first === "you" || first === "others" ? { kind, list: first } : null;
  const text = decoded(first);
  if (text === null) return null;
  if (kind === "place") return { kind, at: text };
  if (kind === "project") return { kind, name: text };
  if (kind === "event") return { kind, id: text };
  if (kind === "online") return isAtGoogle(text) ? { kind, url: text } : null;
  if (kind === "person") return PERSON_UID.test(text) ? { kind, uid: text } : null;
  return null;
}

/** What opens a target in this window. Each window has one: the main window's `OpenTargets`, and the
 *  briefing window's, which asks the main window. */
let opener: ((href: string) => void) | null = null;

export function useTargetOpener(open: (href: string) => void): void {
  useEffect(() => {
    opener = open;
    return () => {
      if (opener === open) opener = null;
    };
  }, [open]);
}

/** The address of a mail, for a link of PM's own to it. */
export const mailHref = (id: number) => `${TARGET_PREFIX}mail/${id}`;

/** The address of a person's page. */
export const personHref = (uid: string) => `${TARGET_PREFIX}person/${uid}`;

/** The address of a list in the Mail tab. */
export const mailListHref = (list: MailListName) => `${TARGET_PREFIX}mails/${list}`;

/** The address of a mail or an event that is only at Google. */
export const onlineHref = (url: string) => `${TARGET_PREFIX}online/${encodeURIComponent(url)}`;

/** Open the thing at an address PM wrote. */
export function openTarget(href: string): void {
  if (readTarget(href)) opener?.(href);
}

/** What shows an event on the page it stands on, so that a press on it there needn't leave: Focus's Upcoming,
 *  while it is on screen. It says whether it has the event. */
let shower: ((eventId: string) => boolean) | null = null;

export function useEventShower(show: (eventId: string) => boolean): void {
  useEffect(() => {
    shower = show;
    return () => {
      if (shower === show) shower = null;
    };
  }, [show]);
}

/** On a row about one thing: a press anywhere on it is a press on that. Its words hold the real link. */
export const OPENS = "data-opens";

/** For the box around words that hold such links: one listener for all of them, as the Markdown renderer
 *  draws them. Each is a real link, so Enter works too. An event that is in Upcoming beside it is shown
 *  there, and opens in the Calendar otherwise. */
export function onTargetClick(e: MouseEvent<HTMLElement>): void {
  const href = pressed(e.target as HTMLElement);
  if (!href?.startsWith(TARGET_PREFIX)) return;
  e.preventDefault();
  const target = readTarget(href);
  if (target?.kind === "event" && shower?.(target.id)) return;
  openTarget(href);
}

function pressed(at: HTMLElement): string | null | undefined {
  const link = at.closest?.("a[href]");
  if (link) return link.getAttribute("href");
  // Not for its buttons, nor at the end of words being marked to copy.
  if (at.closest?.("button, input") || window.getSelection()?.isCollapsed === false) return null;
  return at.closest?.(`[${OPENS}]`)?.getAttribute(OPENS);
}
