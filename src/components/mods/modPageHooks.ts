// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's own surface does for the two experimental calls that put something on screen: `secrets.set`
// (the field where the person types a mod's key) and `notify` (a strip with the mod's name). The
// backend authorises each and counts it (Rust holds the ask and daily limits), then ModFrame performs
// it here, synchronously, from arguments the backend wrote; the frame's own words never reach this
// file. The drawing itself belongs to whoever provides the hooks (ModSecretFields and ModNoticeStrips,
// provided at the app's root): until a provider exists the calls answer as PM's own failure, never as
// a success that showed nothing.

import { createContext } from "react";

import { isCountryCode, isMapBounds, readOffered, type PlaceOffered } from "../../kit/mapData";
import type { BookingHad, DocumentsWanted, ModEvent } from "../../lib/modsTypes";
import type { MapAreaBounds } from "../../lib/types";

/** An area of the map as a mod showed it, to fill in the "Map data" window's form with. */
export interface AreaRequest {
  bounds: MapAreaBounds;
  /** What the mod called it, made plain and short by the backend; null from a mod that shows people. */
  name: string | null;
  /** The mod shows people on its map. */
  showsPeople?: true;
}

/** The mod a call came from, as PM's own record has it (never anything the frame said). */
export interface ModSource {
  modId: string;
  name: string;
  tier: "first" | "second" | "third";
}

/** One key field to show: the manifest's slot, where its key will go, and whether PM holds one. */
export interface SecretAsk {
  name: string;
  host: string;
  header: string;
  set: boolean;
}

export const NOTICE_TONES = ["info", "warn", "good"] as const;
export type NoticeTone = (typeof NOTICE_TONES)[number];

/** The most characters a notice carries (the backend's `NOTIFY_MAX_CHARS`, held equal by a test). */
export const NOTICE_MAX_CHARS = 140;

export interface Notice {
  text: string;
  tone: NoticeTone;
}

/** The most events one press in PM's list of repeating events hands to a mod (the backend's `PICK_MAX`, held
 *  equal by a test). */
export const PICK_MAX = 200;

/** The same of the flights, trains and stays (the backend's `BOOKINGS_MAX`). */
export const BOOKINGS_MAX = 300;

/** The same of documents (the backend's `DOCUMENTS_MAX`). */
export const DOCUMENTS_MAX = 50;

/** The same of people (the backend's `PEOPLE_MAX`). */
export const PEOPLE_MAX = 60;

/** What `ui.openTaskEditor` opens: an existing task by id, or a new one starting from text the mod
 *  prefilled (title, project, date) that the editor shows as the value of its own fields. */
export type TaskEditorRequest =
  | { id: number }
  | { new: { title: string | null; project: string | null; deadline: string | null } };

export interface ModPageHooks {
  /** Show PM's key field for `ask`'s slot of `from`. The key goes from the field to PM's backend
   *  and nowhere else; the hook is given no way to hand it to the frame. */
  askSecret?: (from: ModSource, ask: SecretAsk) => void;
  /** Show `notice` as a strip naming `from`. */
  showNotice?: (from: ModSource, notice: Notice) => void;
  /** Open PM's own task editor on `request` for `from`. Returns false when an editor is already
   *  open (one at a time): the frame is then told it is asking too fast. The provider (the app's
   *  root, beside the reader) draws it; the call does not wait for the editor to close. */
  openTaskEditor?: (from: ModSource, request: TaskEditorRequest) => boolean;
  /** Open PM's own "Map data" window for `from`, on `area` if the mod gave one, or leave it open as it is.
   *  Returns false while another of PM's dialogs is open: the frame is then told it is asking too fast.
   *  An area only fills in the window's form: downloading it is the person's own press there. `country`
   *  opens it at the postcodes instead, for somebody in that country (ISO 3166-1, two capitals). */
  openMapData?: (from: ModSource, area: AreaRequest | undefined, country?: string) => boolean;
  /** Open PM's own list of a calendar's repeating events for `from`, whose frame is `session`'s. What the
   *  person ticks there goes from PM's backend to that frame. Returns false while another of PM's dialogs is
   *  open, or the list is open for another frame. */
  pickCalendarEvents?: (from: ModSource, session: string) => boolean;
  /** Open PM's own list of the flights, trains and stays it finds, for the same and by the same rules. */
  pickBookings?: (from: ModSource, session: string, have: readonly BookingHad[]) => boolean;
  /** Open PM's own list of the person's documents, likewise, with the ones that go with `wanted` first. */
  pickDocuments?: (from: ModSource, session: string, wanted: DocumentsWanted) => boolean;
  /** The same list for one document, whose text the mod gets (`ui.pickDocumentText`). */
  pickDocumentText?: (from: ModSource, session: string, wanted: DocumentsWanted) => boolean;
  /** Open PM's own list of people, with whoever is at `event` first, and what PM knows of each to tick from. */
  pickPeople?: (from: ModSource, session: string, event: ModEvent | null) => boolean;
  /** Open PM's own list of the places `from` offers, where the person ticks the ones PM keeps. The mod is told
   *  nothing of it. */
  offerPlaces?: (from: ModSource, session: string, places: readonly PlaceOffered[]) => boolean;
  /** Open PM's own window for keeping `from`'s list in the person's Google Calendar, where they turn it on or
   *  off. Returns false while another of PM's dialogs is open. */
  openCalendarSync?: (from: ModSource) => boolean;
  /** Show PM's own People tab on the person by that uid. A uid that names nobody opens the tab with nobody
   *  selected, and the mod isn't told which it was. */
  openPerson?: (uid: string) => void;
  /** Take the person to where the document engine is set up (the Documents tab). The frame offers it
   *  as "Set it up" after a call answered `MOD-5007`; PM provisions nothing for a mod. */
  openEngineSetup?: () => void;
}

export const ModPageHooksContext = createContext<ModPageHooks>({});

const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

/** The backend's `secrets.set` arguments, read as untrusted (they crossed IPC as JSON). */
export function readSecretAsk(args: unknown): SecretAsk {
  const a = (args ?? {}) as Record<string, unknown>;
  if (
    !isText(a.name, 64) ||
    !isText(a.host, 253) ||
    !isText(a.header, 64) ||
    typeof a.set !== "boolean"
  ) {
    throw new Error("secrets.set: not a key slot");
  }
  return { name: a.name, host: a.host, header: a.header, set: a.set };
}

/** The backend's `notify` arguments, read as untrusted. The backend already held the text to one
 *  plain line; this only refuses what is not a notice at all. */
export function readNotice(args: unknown): Notice {
  const a = (args ?? {}) as Record<string, unknown>;
  const tone = NOTICE_TONES.find((t) => t === a.tone);
  // Counted in characters, as the backend counts them (a code point, not a UTF-16 unit).
  if (!isText(a.text, NOTICE_MAX_CHARS * 2) || [...a.text].length > NOTICE_MAX_CHARS || !tone) {
    throw new Error("notify: not a notice");
  }
  return { text: a.text, tone };
}

const isNullableText = (v: unknown, max: number): v is string | null =>
  v === null || (typeof v === "string" && v.length > 0 && v.length <= max);

/** The most characters an area's name carries (the backend's `areas::NAME_MAX_CHARS`). */
const AREA_NAME_MAX_CHARS = 60;

/** The backend's `ui.openMapData` arguments, read as untrusted: the area to open the window on, or
 *  undefined for the window as it is. */
export function readMapArea(args: unknown): AreaRequest | undefined {
  if (args === null || args === undefined) return undefined;
  const area = ((args as Record<string, unknown>).area ?? {}) as Record<string, unknown>;
  const name = area.name ?? null;
  if (
    !isMapBounds(area.bounds) ||
    // In code points, as the backend counts them.
    !isNullableText(name, AREA_NAME_MAX_CHARS * 2) ||
    (name !== null && [...name].length > AREA_NAME_MAX_CHARS)
  ) {
    throw new Error("ui.openMapData: not an area");
  }
  return {
    bounds: area.bounds,
    name,
    ...(area.showsPeople === true ? { showsPeople: true as const } : {}),
  };
}

/** The country in the backend's `ui.openMapData` arguments, or undefined where there is none. */
export function readMapCountry(args: unknown): string | undefined {
  const country = (args as { country?: unknown } | null | undefined)?.country;
  if (country === undefined) return undefined;
  if (!isCountryCode(country)) throw new Error("ui.openMapData: not a country");
  return country;
}

/** The backend's `ui.openPerson` arguments, read as untrusted: a person's uid. */
export function readPerson(args: unknown): string {
  const person = (args as { person?: unknown } | null | undefined)?.person;
  if (typeof person !== "string" || !/^[0-9a-f]{32}$/.test(person)) {
    // Never the value: it stands for somebody.
    throw new Error("ui.openPerson: not a person");
  }
  return person;
}

/** The backend's `ui.pickBookings` arguments, read as untrusted: what the mod has already. */
export function readBookingsHad(args: unknown): BookingHad[] {
  const { have } = (args ?? {}) as { have?: unknown };
  const isText = (v: unknown): v is string => typeof v === "string";
  const isHad = (v: unknown): v is BookingHad => {
    const h = (v ?? {}) as Record<string, unknown>;
    return (
      (h.kind === "flight" || h.kind === "train" || h.kind === "stay") &&
      [h.from, h.to].every(isText) &&
      [h.time, h.number].every((t) => t === null || isText(t)) &&
      [h.start, h.end].every((words) => Array.isArray(words) && words.every(isText))
    );
  };
  if (!Array.isArray(have) || !have.every(isHad)) {
    throw new Error("ui.pickBookings: not what a mod has");
  }
  return have;
}

/** The backend's `ui.pickDocuments` and `ui.pickDocumentText` arguments, read as untrusted: the words the documents are wanted for. */
export function readDocumentsWanted(args: unknown): DocumentsWanted {
  const a = (args ?? {}) as Record<string, unknown>;
  const words = (v: unknown): string[] => {
    if (!Array.isArray(v) || !v.every((word) => typeof word === "string")) {
      throw new Error("not words to look for");
    }
    return v as string[];
  };
  return { sure: words(a.sure), words: words(a.words) };
}

/** The backend's `ui.pickPeople` arguments, read as untrusted: the event they are wanted for, or null for none. */
export function readPeopleWanted(args: unknown): ModEvent | null {
  const event = (args as { event?: unknown } | null | undefined)?.event ?? null;
  if (event === null) return null;
  const { uid, start } = event as Record<string, unknown>;
  if (!isText(uid, 2000) || !isText(start, 100)) {
    throw new Error("ui.pickPeople: not an event");
  }
  return { uid, start };
}

/** The backend's `places.offer` arguments, read as untrusted: the places a mod offers. */
export function readPlacesOffered(args: unknown): PlaceOffered[] {
  const places = readOffered(args);
  // Never what they were: it is where somebody lives.
  if (places === null) throw new Error("places.offer: not places");
  return places;
}

/** The backend's `ui.savePicture` arguments, read as untrusted: a file's name, and the picture as base64. */
export function readPicture(args: unknown): { name: string; png: string } {
  const { name, png } = (args ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || typeof png !== "string") {
    throw new Error("ui.savePicture: not a picture");
  }
  return { name, png };
}

/** The backend's `ui.saveFile` arguments, read as untrusted: a file's name, and what is in it. */
export function readFileToSave(args: unknown): { name: string; json: string } {
  const { name, json } = (args ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || typeof json !== "string") {
    throw new Error("ui.saveFile: not a file");
  }
  return { name, json };
}

/** The backend's `ui.openTaskEditor` arguments, read as untrusted. */
export function readTaskEditorRequest(args: unknown): TaskEditorRequest {
  const a = (args ?? {}) as Record<string, unknown>;
  if (typeof a.id === "number") {
    if (!Number.isSafeInteger(a.id) || a.id <= 0) throw new Error("ui.openTaskEditor: not a task");
    return { id: a.id };
  }
  const n = (a.new ?? null) as Record<string, unknown> | null;
  if (
    n === null ||
    typeof n !== "object" ||
    !isNullableText(n.title, 1000) ||
    !isNullableText(n.project, 1000) ||
    !isNullableText(n.deadline, 10)
  ) {
    throw new Error("ui.openTaskEditor: not a task to start from");
  }
  return { new: { title: n.title, project: n.project, deadline: n.deadline } };
}
