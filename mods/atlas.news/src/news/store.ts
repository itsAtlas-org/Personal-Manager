// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's one source of truth: what is stored, what the feeds said and what the person asked for,
// put together as the state the page draws from (types.ts). This file decides when things happen. How
// a feed is read, what is kept of it and what a briefing is made of are the files it calls.
//
// Three rules shape it:
// - What the person chose or saved is never overwritten blind. A change is held as a change ("add this
//   story"), so when PM says that another window wrote first, it is made again on top of what is there
//   now. A value that can't be read is left alone for good.
// - A publisher is not asked more often than its feed is worth, nor twice at once.
// - The AI model may cost money. News asks it by itself only once after it opens, when every feed is
//   in, for the briefings that are due, and stops at the first failure.

import { CODE, PmError, complete, getStored, setStored } from "../lib/pm";
import {
  BRIEFING_LEAST,
  briefingRequest,
  briefingStories,
  makeBriefing,
  writtenThisSpan,
} from "./briefing";
import { readBriefing } from "./briefingText";
import { RETRY_LEAST, RETRY_MOST, fetchFeed, waitText } from "./fetchFeed";
import { SOURCES } from "./sources";
import {
  NO_CACHE,
  NO_SETTINGS,
  SAVED_MOST,
  readBriefings,
  readCache,
  readSaved,
  readSettings,
  writeBriefings,
  writeCache,
  writeSaved,
  writeSettings,
  type FeedCache,
  type Read,
} from "./stored";
import {
  MINUTE,
  type Briefing,
  type NewsState,
  type NewsStore,
  type SavedStory,
  type Settings,
  type Source,
  type SourceId,
  type SourceState,
  type Span,
  type Story,
} from "./types";

/** The key one source's stories are kept under. */
export const storyKey = (id: SourceId): string => `stories.${id}`;

/** The clock, so that a test has its own. */
export interface StoreEnv {
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

const REAL_CLOCK: StoreEnv = {
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How often an open page looks for feeds that are due. */
const LOOK_EVERY = 5 * MINUTE;
/** A feed read this recently is not read again by Refresh. */
const JUST_READ = 2 * MINUTE;
/** Feeds read at a time. PM allows a mod 4 fetches at once. */
const READ_AT_ONCE = 3;
/** How often a change is made again because another window wrote first. */
const STALE_TRIES = 3;

const SPANS: readonly Span[] = ["day", "week"];

const NOT_SAVED = "Your change wasn't saved.";
const TOO_FEW = "There aren't enough stories yet for a briefing.";
const NO_POINTS = "The model's answer couldn't be used. Try again.";
const SETTINGS_LOCKED = "Your choices can't be read, so they can't be changed.";
const SAVED_LOCKED = "Your saved stories can't be read, so nothing can be saved.";
const SAVED_FULL = `You have ${SAVED_MOST} saved stories, which is as many as News keeps. Remove one to save another.`;

/** What to say about a failure: PM's own sentence when it is one. */
const reasonOf = (error: unknown): string =>
  error instanceof PmError ? error.message : "Something went wrong. Try again.";

// --- one stored value -----------------------------------------------------------------------------

type Change<T> = (value: T) => T;

interface Shelf<T> {
  /** Read the key, and `show` what it holds. Never rejects. */
  open(): Promise<void>;
  /** The key was read, so it may be written. */
  isOpen(): boolean;
  /** Store a change. It is ignored while the key isn't open. */
  change(change: Change<T>): void;
}

interface ShelfOptions<T> {
  key: string;
  /** What a key with nothing in it holds. */
  empty: T;
  read(raw: unknown): Read<T>;
  write(value: T): unknown;
  /** Told what the key holds whenever that is news to the page: once it is read, when another window's
   *  change came in, and when a write failed (`problem` says why). Null: what is there can't be read,
   *  and the key is never written. */
  show(value: T | null, problem: string | null): void;
  /** Runs one write after another. */
  queue(job: () => Promise<void>): void;
}

/** One key of PM's storage, and the changes that are not in it yet. */
function shelf<T>({ key, empty, read, write, show, queue }: ShelfOptions<T>): Shelf<T> {
  let stored = empty;
  let open = false;
  let changes: Change<T>[] = [];
  let queued = false;

  const made = (list: readonly Change<T>[]): T =>
    list.reduce((value, change) => change(value), stored);

  const load = async () => {
    const got = read(await getStored(key));
    open = got.kind !== "unreadable";
    stored = got.kind === "ok" ? got.value : empty;
  };

  const flush = async () => {
    queued = false;
    if (!open) return;
    const mine = changes;
    changes = [];
    let problem = "";
    for (let tries = 0; open && tries <= STALE_TRIES; tries += 1) {
      const value = made(mine);
      try {
        await setStored(key, write(value));
        stored = value;
        if (tries > 0) show(made(changes), null);
        return;
      } catch (error) {
        problem = reasonOf(error);
        if (!(error instanceof PmError) || error.code !== CODE.staleRevision) break;
      }
      problem = "It was changed somewhere else at the same time. Try again.";
      try {
        await load();
      } catch (error) {
        problem = reasonOf(error);
        break;
      }
    }
    show(open ? made(changes) : null, problem);
  };

  return {
    async open() {
      try {
        await load();
      } catch {
        // PM refused, so what is there isn't known: the key stays closed.
      }
      show(open ? stored : null, null);
    },
    isOpen: () => open,
    change(change) {
      if (!open) return;
      changes.push(change);
      if (queued) return;
      queued = true;
      queue(flush);
    },
  };
}

/** For a key that only holds what can be made again: when it can't be read it counts as empty, and is
 *  written over. */
const orNone = <T>(got: Read<T>): Read<T> => (got.kind === "unreadable" ? { kind: "none" } : got);

// --- the store ------------------------------------------------------------------------------------

/** One source's place in the store. */
interface Desk {
  readonly source: Source;
  readonly host: string;
  readonly shelf: Shelf<FeedCache>;
  cache: FeedCache;
  /** Its key has been read, or is being read. */
  opened: boolean;
  /** `opening`: its key is being read. `waiting`: its feed is to be read. `reading`: it is being read.
   *  A source turned off keeps `reading` until its answer is in, so its site stays taken. */
  busy: "opening" | "waiting" | "reading" | null;
  error: string | null;
  /** The last try failed, so it isn't read again by itself before this. Refresh may. */
  retryAt: number;
}

type Briefings = Record<Span, Briefing | null>;

export function createNewsStore(env: Partial<StoreEnv> = {}): NewsStore {
  const { now, setTimer, clearTimer } = { ...REAL_CLOCK, ...env };
  const listeners = new Set<() => void>();
  /** `opening`: storage is being read. Only while it is `open` is anything asked for or taken in. */
  let life: "new" | "opening" | "open" | "stopped" = "new";
  let timer: unknown = null;
  /** The feeds that were due when News opened are not all in yet. */
  let arriving = true;

  /** Every write, one after the other. */
  let writes: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>) => {
    writes = writes.then(job).catch(() => undefined);
  };

  const desks = SOURCES.map((source): Desk => {
    const desk: Desk = {
      source,
      host: new URL(source.feedUrl).host,
      shelf: shelf<FeedCache>({
        key: storyKey(source.id),
        empty: NO_CACHE,
        read: (raw) => orNone(readCache(raw, source)),
        write: writeCache,
        show: (cache, problem) => {
          // A failed write is not worth a word: the news is on the page, and will be fetched again.
          if (cache === null || problem !== null) return;
          desk.cache = cache;
          const until = waitOf(desk);
          if (until !== null) desk.error = waitText(source, until, now());
        },
        queue,
      }),
      cache: NO_CACHE,
      opened: false,
      busy: null,
      error: null,
      retryAt: 0,
    };
    return desk;
  });

  let state: NewsState = {
    ready: false,
    settings: NO_SETTINGS,
    stories: [],
    sources: sourcesNow(NO_SETTINGS),
    saved: [],
    locked: { settings: false, saved: false },
    briefings: { day: null, week: null },
    writing: null,
    briefingError: null,
    notice: null,
  };

  function set(patch: Partial<NewsState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  // Function declarations, because the first state is made from them.
  function isOn(desk: Desk, settings: Settings = state.settings): boolean {
    return settings.started && settings.sources.includes(desk.source.id);
  }

  function sourcesNow(settings: Settings): Record<SourceId, SourceState> {
    const entries = desks.map((desk) => {
      const on = isOn(desk, settings);
      const at: SourceState = {
        loading: on && desk.busy !== null,
        checkedAt: desk.cache.checkedAt,
        error: on ? desk.error : null,
      };
      return [desk.source.id, at] as const;
    });
    return Object.fromEntries(entries) as Record<SourceId, SourceState>;
  }

  function storiesNow(settings: Settings): Story[] {
    return desks
      .flatMap((desk) => (isOn(desk, settings) ? desk.cache.stories : []))
      .sort((a, b) => b.time - a.time);
  }

  // --- settings, saved stories and briefings, as stored ---

  function showSettings(settings: Settings, rest: Partial<NewsState> = {}) {
    for (const desk of desks) {
      if (desk.busy === "waiting" && !isOn(desk, settings)) desk.busy = null;
    }
    set({
      ...rest,
      settings,
      stories: storiesNow(settings),
      sources: sourcesNow(settings),
    });
    void follow();
  }

  const failure = (problem: string | null): Partial<NewsState> =>
    problem === null ? {} : { notice: `${NOT_SAVED} ${problem}` };

  const settingsShelf = shelf<Settings>({
    key: "settings",
    empty: NO_SETTINGS,
    read: readSettings,
    write: writeSettings,
    show: (settings, problem) =>
      showSettings(settings ?? NO_SETTINGS, {
        ...failure(problem),
        locked: { ...state.locked, settings: settings === null },
      }),
    queue,
  });

  const savedShelf = shelf<readonly SavedStory[]>({
    key: "saved",
    empty: [],
    read: readSaved,
    write: writeSaved,
    show: (saved, problem) =>
      set({
        ...failure(problem),
        saved: saved ?? [],
        locked: { ...state.locked, saved: saved === null },
      }),
    queue,
  });

  const briefingsShelf = shelf<Briefings>({
    key: "briefings",
    empty: { day: null, week: null },
    read: (raw) => orNone(readBriefings(raw)),
    write: writeBriefings,
    show: (briefings, problem) => {
      // A failed write says nothing here either, and the briefing just written stays on the page.
      if (briefings !== null && problem === null) set({ briefings });
    },
    queue,
  });

  function changeSettings(change: Change<Settings>) {
    if (!state.ready) return;
    if (state.locked.settings) return set({ notice: SETTINGS_LOCKED });
    settingsShelf.change(change);
    showSettings(change(state.settings), { notice: null });
  }

  function changeSaved(change: Change<readonly SavedStory[]>) {
    if (!state.ready) return;
    if (state.locked.saved) return set({ notice: SAVED_LOCKED });
    savedShelf.change(change);
    set({ saved: change(state.saved), notice: null });
  }

  // --- reading feeds ---

  // Both of these are stored, so either may have been noted by a clock that has since been put right.

  /** When the wait the publisher asked for is over, or null when there is none. A function
   *  declaration, because a desk's shelf asks too. */
  function waitOf({ cache: { waitUntil } }: Desk): number | null {
    if (waitUntil === null) return null;
    const left = waitUntil - now();
    return left > 0 && left <= RETRY_MOST ? waitUntil : null;
  }

  /** It was last read at least `ms` ago, or never. */
  const unreadFor = ({ cache: { checkedAt } }: Desk, ms: number) =>
    checkedAt === null || Math.abs(now() - checkedAt) >= ms;

  const isDue = (desk: Desk) =>
    waitOf(desk) === null && now() >= desk.retryAt && unreadFor(desk, desk.source.freshFor);

  const mayRefresh = (desk: Desk) => waitOf(desk) === null && unreadFor(desk, JUST_READ);

  /** Read what is kept for the sources now on, once each, and then the feeds that are due. */
  async function follow(): Promise<void> {
    if (life !== "open") return;
    const unopened = desks.filter((desk) => isOn(desk) && !desk.opened);
    if (unopened.length > 0) {
      for (const desk of unopened) {
        desk.opened = true;
        desk.busy = "opening";
      }
      set({ sources: sourcesNow(state.settings) });
      await Promise.all(unopened.map((desk) => desk.shelf.open()));
      for (const desk of unopened) desk.busy = null;
      set({ stories: storiesNow(state.settings), sources: sourcesNow(state.settings) });
    }
    readThose(isDue);
  }

  /** Read the feeds of the sources that are on and that `wanted` picks. */
  function readThose(wanted: (desk: Desk) => boolean) {
    if (life !== "open") return;
    const picked = desks.filter((desk) => desk.busy === null && isOn(desk) && wanted(desk));
    if (picked.length === 0) return;
    for (const desk of picked) desk.busy = "waiting";
    readNext();
  }

  /** Start as many of the waiting readings as may run now: a few at a time, and one at a time from
   *  one site (arXiv allows a single connection, and TLDR has two feeds). */
  function readNext() {
    for (const desk of desks) {
      const reading = desks.filter((other) => other.busy === "reading");
      if (reading.length >= READ_AT_ONCE) break;
      if (desk.busy !== "waiting" || reading.some((other) => other.host === desk.host)) continue;
      desk.busy = "reading";
      void read(desk);
    }
    set({ sources: sourcesNow(state.settings) });
  }

  async function read(desk: Desk): Promise<void> {
    const got = await fetchFeed(desk.source, desk.cache, now());
    if (life !== "open") return;
    const keep = (cache: FeedCache) => {
      desk.cache = cache;
      desk.shelf.change(() => cache);
    };
    desk.busy = null;
    if (got.kind === "failed") {
      desk.error = got.text;
      desk.retryAt = now() + RETRY_LEAST;
    } else if (got.kind === "wait") {
      desk.error = waitText(desk.source, got.until, now());
      keep({ ...desk.cache, waitUntil: got.until });
    } else if (isOn(desk)) {
      desk.error = null;
      desk.retryAt = 0;
      keep(got.cache);
      set({ stories: storiesNow(state.settings) });
    }
    readNext();
    await writeDue();
  }

  /** Look for feeds that are due, now and then, for as long as the page is open. */
  function lookLater() {
    timer = setTimer(() => {
      readThose(isDue);
      lookLater();
    }, LOOK_EVERY);
  }

  // --- briefings ---

  /** Write one briefing. False when that failed. */
  async function write(span: Span): Promise<boolean> {
    const { messages, maxTokens, used } = briefingRequest(
      briefingStories(state.stories, span, now()),
      span,
    );
    set({ writing: span, briefingError: null });
    let briefing: Briefing | null = null;
    let problem = NO_POINTS;
    try {
      const { text, truncated, model } = await complete(messages, maxTokens);
      const points = readBriefing(text, used, truncated);
      if (points.length > 0) {
        briefing = makeBriefing({
          span,
          points,
          model,
          read: used.length,
          cutShort: truncated,
          now: now(),
        });
      }
    } catch (error) {
      problem = reasonOf(error);
    }
    // Turned off, or closed, while the model was answering: nobody wants the answer any more.
    if (life !== "open" || !state.settings.briefings) {
      set({ writing: null });
      return true;
    }
    if (briefing === null) {
      set({ writing: null, briefingError: { span, text: problem } });
      return false;
    }
    const written = briefing;
    const add: Change<Briefings> = (kept) => ({ ...kept, [span]: written });
    briefingsShelf.change(add);
    set({ writing: null, briefings: add(state.briefings) });
    return true;
  }

  /** News has opened and the last of its feeds is in: write the briefings that are due, if it was told
   *  to. Only then, because the person was told that it happens when they open News. */
  async function writeDue(): Promise<void> {
    if (!arriving || desks.some((desk) => desk.busy !== null)) return;
    arriving = false;
    // Without the stored ones it can't be known what was written today.
    if (!briefingsShelf.isOpen()) return;
    for (const span of SPANS) {
      const { settings, stories, briefings, writing } = state;
      if (life !== "open" || !settings.briefings || !settings.autoBriefings) return;
      // The person asked for one meanwhile.
      if (writing !== null) return;
      if (writtenThisSpan(briefings[span], span, now())) continue;
      if (briefingStories(stories, span, now()).length < BRIEFING_LEAST) continue;
      if (!(await write(span))) return;
    }
  }

  return {
    get: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async start() {
      if (life !== "new") return;
      life = "opening";
      await Promise.all([settingsShelf.open(), savedShelf.open(), briefingsShelf.open()]);
      if (life !== "opening") return;
      life = "open";
      lookLater();
      // With the stories kept from last time already there, a page that opens never looks empty first.
      await follow();
      set({ ready: true });
      // When no feed was due there is no last reading to wait for.
      void writeDue();
    },

    begin({ topics, briefings }) {
      const sources = SOURCES.filter((s) => topics.includes(s.topic)).map((s) => s.id);
      changeSettings((settings) => ({ ...settings, started: true, sources, briefings }));
    },

    setSource(id, on) {
      // From the catalogue's side, so that the list keeps its order.
      changeSettings((settings) => ({
        ...settings,
        sources: SOURCES.map((s) => s.id).filter((each) =>
          each === id ? on : settings.sources.includes(each),
        ),
      }));
    },

    setBriefings(on) {
      changeSettings((settings) => ({ ...settings, briefings: on }));
    },

    setAutoBriefings(on) {
      changeSettings((settings) => ({ ...settings, autoBriefings: on }));
    },

    refresh() {
      readThose(mayRefresh);
    },

    save(story) {
      const isSaved = (list: readonly SavedStory[]) => list.some((each) => each.id === story.id);
      if (isSaved(state.saved)) return;
      if (state.saved.length >= SAVED_MOST) return set({ notice: SAVED_FULL });
      const saving: SavedStory = {
        // Undo saves a saved story again: it says its source's name itself, which can be the only
        // place left that does.
        sourceName: SOURCES.find((s) => s.id === story.source)?.name ?? story.source,
        ...story,
        savedAt: now(),
      };
      changeSaved((list) => (isSaved(list) ? list : [saving, ...list]));
    },

    unsave(id) {
      changeSaved((list) => list.filter((story) => story.id !== id));
    },

    writeBriefing(span) {
      if (life !== "open" || state.writing !== null || !state.settings.briefings) return;
      if (briefingStories(state.stories, span, now()).length < BRIEFING_LEAST) {
        return set({ briefingError: { span, text: TOO_FEW } });
      }
      void write(span);
    },

    dismissNotice() {
      if (state.notice !== null) set({ notice: null });
    },

    async idle() {
      // What is being stored can be followed by more of it.
      let seen: Promise<void>;
      do {
        seen = writes;
        await seen;
      } while (seen !== writes);
    },

    stop() {
      life = "stopped";
      clearTimer(timer);
    },
  };
}
