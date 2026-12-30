// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what PM's storage holds. A stored value can be from another version of this mod, or
// from a backup that was changed, so nothing in it is trusted: a value whose outside is wrong is
// "unreadable" (the store then leaves it alone), and inside a good one a bad item is dropped.

import { MODEL_MOST } from "./briefing";
import { POINT_MOST } from "./briefingText";
import { AUTHOR_MOST, EXCERPT_MOST, TITLE_MOST, URL_MOST } from "./feeds";
import { KEEP_MOST } from "./library";
import { SOURCES, TOPICS, isSourceId, sourceOf } from "./sources";
import { clip } from "./text";
import type {
  Briefing,
  BriefingPoint,
  BriefingRef,
  SavedStory,
  Settings,
  Source,
  SourceId,
  Span,
  Story,
  TopicId,
} from "./types";

export type Read<T> = { kind: "none" } | { kind: "ok"; value: T } | { kind: "unreadable" };

/** What is kept of one source's feed. `etag` and `lastModified` go back to the publisher with the next
 *  reading, so it can answer "nothing new"; "" when it gave none. */
export interface FeedCache {
  etag: string;
  lastModified: string;
  /** When it was last read, or null when it never was. */
  checkedAt: number | null;
  /** The publisher asked for a wait until then, or null. It is kept because a tab switch ends the page,
   *  and the next one has to keep to it too. */
  waitUntil: number | null;
  /** When the site last answered with something other than its feed, or null. Kept for the same
   *  reason. */
  failedAt: number | null;
  stories: Story[];
}

/** A source whose feed was never read. */
export const NO_CACHE: FeedCache = {
  etag: "",
  lastModified: "",
  checkedAt: null,
  waitUntil: null,
  failedAt: null,
  stories: [],
};

/** A briefing the model was asked for and that isn't here yet. The page can close before the answer
 *  comes: PM keeps it, and this is what the next page needs to read it. */
export interface Asked {
  readonly span: Span;
  readonly at: number;
  /** The stories the model was given, in its order: the answer names them by number. */
  readonly stories: readonly BriefingRef[];
}

/** What is kept of the briefings. `tried` is when News last asked for each by itself: one that was
 *  asked for, perhaps paid for, and never came leaves no other mark. */
export type KeptBriefings = Readonly<Record<Span, Briefing | null>> & {
  readonly tried: Readonly<Partial<Record<Span, number>>>;
  readonly asked: Asked | null;
};

export const NO_BRIEFINGS: KeptBriefings = { day: null, week: null, tried: {}, asked: null };

/** Before the first choice. */
export const NO_SETTINGS: Settings = {
  started: false,
  sources: [],
  briefings: false,
  autoBriefings: false,
};

/** The most stories a person can save. The store holds to it when saving; a longer list that is
 *  already stored is read whole, because what is left out here would be lost at the next save. */
export const SAVED_MOST = 500;

/** The longest header PM passes on. */
const HEADER_MOST = 1024;

/** The last moment a Date can hold. A number past it makes a Date that throws when it is written. */
const TIME_MOST = 8.64e15;

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isTime = (v: unknown): v is number => typeof v === "number" && v > 0 && v <= TIME_MOST;

const isWords = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

const isTopicId = (v: unknown): v is TopicId => TOPICS.some((t) => t.id === v);

/** The outside every stored value has. */
function open(raw: unknown): Read<Fields> {
  if (raw === null) return { kind: "none" };
  return isFields(raw) && raw.v === 1 ? { kind: "ok", value: raw } : { kind: "unreadable" };
}

/** The items of a list that `read` accepts, without the ones it turned down. */
function readList<T>(raw: readonly unknown[], read: (item: unknown) => T | null): T[] {
  return raw.map(read).filter((item): item is Exclude<typeof item, null> => item !== null);
}

/** A list without the later copies of a story: the page tells stories apart by their ids. */
function onceEach<T extends Story>(stories: readonly T[]): T[] {
  const met = new Set<string>();
  return stories.filter((s) => !met.has(s.id) && met.add(s.id));
}

/** The host of an address the page may show as a link, with its port if it names one; null for
 *  anything PM would refuse to open (not https, or a user name in it) or that is too long. */
function linkHost(url: string): string | null {
  if (url.length > URL_MOST || /[\s\p{Cc}]/u.test(url)) return null;
  try {
    const { protocol, username, password, host } = new URL(url);
    return protocol === "https:" && username === "" && password === "" ? host : null;
  } catch {
    return null;
  }
}

/** A website's name: parts with dots between them, no port, and not an IP address. */
const isSiteName = (host: string): boolean =>
  /^[^.:[\]]+(?:\.[^.:[\]]+)+$/.test(host) && !/^[\d.]+$/.test(host);

/** A story of `source`, or null. The id is made again from its parts, so it is always the id the feed
 *  would give the same story. */
function readStory(raw: Fields, source: SourceId, hostOk: (host: string) => boolean): Story | null {
  const { title, url, excerpt, author, time, timeKind } = raw;
  if (!isWords(title) || typeof excerpt !== "string" || typeof author !== "string") return null;
  if (!isTime(time)) return null;
  if (timeKind !== "published" && timeKind !== "updated" && timeKind !== "seen") return null;
  if (typeof url !== "string") return null;
  const host = linkHost(url);
  if (host === null || !hostOk(host)) return null;
  return {
    id: `${source}|${url}`,
    source,
    title: clip(title, TITLE_MOST),
    url,
    excerpt: clip(excerpt, EXCERPT_MOST),
    author: clip(author, AUTHOR_MOST),
    time,
    timeKind,
  };
}

export function readSettings(raw: unknown): Read<Settings> {
  const opened = open(raw);
  if (opened.kind !== "ok") return opened;
  const { started, sources, briefings, autoBriefings } = opened.value;
  if (
    typeof started !== "boolean" ||
    !Array.isArray(sources) ||
    typeof briefings !== "boolean" ||
    typeof autoBriefings !== "boolean"
  ) {
    return { kind: "unreadable" };
  }
  // From the catalogue's side: its order, each once, and no id it doesn't have.
  const on = SOURCES.filter((s) => sources.includes(s.id)).map((s) => s.id);
  return { kind: "ok", value: { started, sources: on, briefings, autoBriefings } };
}

export function writeSettings(s: Settings): unknown {
  return { v: 1, ...s };
}

function readSavedStory(raw: unknown): SavedStory | null {
  if (!isFields(raw)) return null;
  const { source, sourceName, savedAt } = raw;
  if (typeof source !== "string" || !/^[a-z0-9-]{1,64}$/.test(source)) return null;
  if (!isWords(sourceName)) return null;
  // The source may have left the catalogue since, so this can be an id `SourceId` doesn't name. The
  // story stays: check `isSourceId` before `sourceOf` for anything saved.
  const story = readStory(raw, source as SourceId, isSiteName);
  return (
    story && {
      ...story,
      sourceName: clip(sourceName, AUTHOR_MOST),
      // Nothing depends on it, so a story isn't lost for the want of it.
      savedAt: isTime(savedAt) ? savedAt : story.time,
    }
  );
}

export function readSaved(raw: unknown): Read<SavedStory[]> {
  const opened = open(raw);
  if (opened.kind !== "ok") return opened;
  const { stories } = opened.value;
  if (!Array.isArray(stories)) return { kind: "unreadable" };
  return { kind: "ok", value: onceEach(readList(stories, readSavedStory)) };
}

export function writeSaved(list: readonly SavedStory[]): unknown {
  return { v: 1, stories: list };
}

function readRef(raw: unknown): BriefingRef | null {
  if (!isFields(raw)) return null;
  const { source, title, url } = raw;
  if (!isSourceId(source) || !isWords(title) || typeof url !== "string") return null;
  const host = linkHost(url);
  if (host === null || !sourceOf(source).linkHosts.includes(host)) return null;
  return { source, title: clip(title, TITLE_MOST), url };
}

function readPoint(raw: unknown): BriefingPoint | null {
  if (!isFields(raw) || !isTopicId(raw.topic) || !isWords(raw.text)) return null;
  const refs = Array.isArray(raw.refs) ? readList(raw.refs, readRef) : [];
  return refs.length > 0 ? { topic: raw.topic, text: clip(raw.text, POINT_MOST), refs } : null;
}

function readBriefing(raw: unknown): Briefing | null {
  if (!isFields(raw) || !Array.isArray(raw.points)) return null;
  const { writtenAt, model, read, cutShort } = raw;
  if (!isTime(writtenAt) || typeof model !== "string" || typeof cutShort !== "boolean") return null;
  if (typeof read !== "number" || !Number.isInteger(read) || read < 0) return null;
  const points = readList(raw.points, readPoint);
  if (points.length === 0) return null;
  return { writtenAt, model: clip(model, MODEL_MOST), read, cutShort, points };
}

/** Null unless it is whole: with one story gone, the answer's numbers would name the wrong ones. */
function readAsked(raw: unknown): Asked | null {
  if (!isFields(raw) || !Array.isArray(raw.stories)) return null;
  const { span, at } = raw;
  if ((span !== "day" && span !== "week") || !isTime(at)) return null;
  const stories = readList(raw.stories, readRef);
  return stories.length === raw.stories.length ? { span, at, stories } : null;
}

export function readBriefings(raw: unknown): Read<KeptBriefings> {
  const opened = open(raw);
  if (opened.kind !== "ok") return opened;
  const { day, week, tried, asked } = opened.value;
  const at = isFields(tried) ? tried : {};
  return {
    kind: "ok",
    value: {
      day: readBriefing(day),
      week: readBriefing(week),
      tried: {
        day: isTime(at.day) ? at.day : undefined,
        week: isTime(at.week) ? at.week : undefined,
      },
      asked: readAsked(asked),
    },
  };
}

export function writeBriefings({ asked, ...rest }: KeptBriefings): unknown {
  return { v: 1, ...rest, ...(asked === null ? {} : { asked }) };
}

/** What a publisher's header may hold to be sent back to it. */
const headerText = (v: unknown): string =>
  typeof v === "string" && v.length <= HEADER_MOST && /^[ -~]*$/.test(v) ? v : "";

export function readCache(raw: unknown, source: Source): Read<FeedCache> {
  const opened = open(raw);
  if (opened.kind !== "ok") return opened;
  const { etag, lastModified, checkedAt, waitUntil, failedAt, stories } = opened.value;
  if (checkedAt !== null && !isTime(checkedAt)) return { kind: "unreadable" };
  if (!Array.isArray(stories)) return { kind: "unreadable" };
  const good = readList(stories, (item) =>
    isFields(item) && item.source === source.id
      ? readStory(item, source.id, (host) => source.linkHosts.includes(host))
      : null,
  );
  // With a story dropped, "nothing new" would leave the hole there: forget the two, and the next
  // reading gets the whole feed.
  const whole = good.length === stories.length;
  return {
    kind: "ok",
    value: {
      etag: whole ? headerText(etag) : "",
      lastModified: whole ? headerText(lastModified) : "",
      checkedAt,
      waitUntil: isTime(waitUntil) ? waitUntil : null,
      failedAt: isTime(failedAt) ? failedAt : null,
      stories: onceEach(good).slice(0, KEEP_MOST),
    },
  };
}

export function writeCache(c: FeedCache): unknown {
  return { v: 1, ...c };
}
