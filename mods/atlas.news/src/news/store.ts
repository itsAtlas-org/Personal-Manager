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
// - The AI model may cost money. News asks it by itself at most once a day for today's briefing and
//   once in 7 days for the week's. It notes the try before it asks: a tab switch ends the page, but
//   not the cost. The answer isn't lost either: PM keeps it, and the next page picks it up.

import { AI_OFF, isNotAllowed } from "../lib/permissions";
import {
  CODE,
  PmError,
  complete,
  getStored,
  keptCompletion,
  setStored,
  showOnFocus,
  type Completion,
} from "../lib/pm";
import {
  BRIEFING_LEAST,
  briefingRequest,
  briefingStories,
  inThisSpan,
  makeBriefing,
} from "./briefing";
import { readBriefing } from "./briefingText";
import { focusLines } from "./focus";
import { RETRY_LEAST, RETRY_MOST, failedText, fetchFeed, waitText } from "./fetchFeed";
import { SOURCES } from "./sources";
import {
  NO_BRIEFINGS,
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
  type Asked,
  type FeedCache,
  type KeptBriefings,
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
import { say } from "../../../../src/kit/lib/words";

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
/** Nor is one whose site answered with an error this recently: arXiv allows one request in 3 seconds. */
const JUST_FAILED = 10_000;
/** Feeds read at a time. PM allows a mod 4 fetches at once. */
const READ_AT_ONCE = 3;
/** How often a page that opened while the model was still writing asks PM for the answer. */
const ASK_AGAIN = 3_000;
/** How often a change is made again because another window wrote first. */
const STALE_TRIES = 3;

const SPANS: readonly Span[] = ["day", "week"];

const NOT_SAVED = say("Your change wasn't saved.");
const TOO_FEW = say("There aren't enough stories yet for a briefing.");
const NO_POINTS = say("The model's answer couldn't be used. Try again.");
const NOT_FINISHED = say("The last briefing wasn't finished. You can write it again.");
const SETTINGS_LOCKED = say("Your choices can't be read, so they can't be changed.");
const SAVED_LOCKED = say("Your saved stories can't be read, so nothing can be saved.");
const SAVED_FULL = say(
  "You have {savedmost} saved stories, which is as many as News keeps. Remove one to save another.",
  { savedmost: SAVED_MOST },
);

/** What to say about a failure: PM's own sentence when it is one. */
const reasonOf = (error: unknown): string =>
  error instanceof PmError ? error.message : say("Something went wrong. Try again.");

// --- one stored value -----------------------------------------------------------------------------

type Change<T> = (value: T) => T;

interface Shelf<T> {
  /** Read the key, and `show` what it holds. Never rejects. */
  open(): Promise<void>;
  /** Store a change, and tell what is stored with it in. Null when it couldn't be, or when the key
   *  isn't open: only a key that was read may be written. Never rejects. */
  change(change: Change<T>): Promise<T | null>;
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
  queue: Queue;
}

/** Null when the job threw. */
type Queue = <R>(job: () => Promise<R>) => Promise<R | null>;

/** One key of PM's storage, and the changes that are not in it yet. */
function shelf<T>({ key, empty, read, write, show, queue }: ShelfOptions<T>): Shelf<T> {
  let stored = empty;
  let open = false;
  let changes: Change<T>[] = [];
  /** The write that will take `changes` with it, once one is queued. */
  let next: Promise<T | null> | null = null;

  const made = (list: readonly Change<T>[]): T =>
    list.reduce((value, change) => change(value), stored);

  const load = async () => {
    const got = read(await getStored(key));
    open = got.kind !== "unreadable";
    stored = got.kind === "ok" ? got.value : empty;
  };

  const flush = async (): Promise<T | null> => {
    next = null;
    if (!open) return null;
    const mine = changes;
    changes = [];
    let problem = "";
    for (let tries = 0; open && tries <= STALE_TRIES; tries += 1) {
      const value = made(mine);
      try {
        await setStored(key, write(value));
        stored = value;
        if (tries > 0) show(made(changes), null);
        return value;
      } catch (error) {
        problem = reasonOf(error);
        if (!(error instanceof PmError) || error.code !== CODE.staleRevision) break;
      }
      problem = say("It was changed somewhere else at the same time. Try again.");
      try {
        await load();
      } catch (error) {
        problem = reasonOf(error);
        break;
      }
    }
    show(open ? made(changes) : null, problem);
    return null;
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
    change(change) {
      if (!open) return Promise.resolve(null);
      changes.push(change);
      next ??= queue(flush);
      return next;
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

export function createNewsStore(env: Partial<StoreEnv> = {}): NewsStore {
  const { now, setTimer, clearTimer } = { ...REAL_CLOCK, ...env };
  const listeners = new Set<() => void>();
  /** `opening`: storage is being read. Only while it is `open` is anything asked for or taken in. */
  let life: "new" | "opening" | "open" | "stopped" = "new";
  let timer: unknown = null;
  /** The wait before PM is asked again for a kept answer. */
  let askTimer: unknown = null;
  /** The briefing the last page asked for and didn't get, until this one has it. */
  let left: Asked | null = null;
  /** The feeds that were due when News opened are not all in yet. */
  let arriving = true;
  /** What PM's Focus was last given, and whether a feed was read since: PM shows when it got them. */
  let onFocus = "";
  let readSince = false;

  /** Every write, one after the other. */
  let writes: Promise<unknown> = Promise.resolve();
  const queue: Queue = (job) => {
    const done = writes.then(job).catch(() => null);
    writes = done;
    return done;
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
          else if (cache.failedAt !== null && !longAgo(cache.failedAt, RETRY_LEAST)) {
            desk.retryAt = cache.failedAt + RETRY_LEAST;
            desk.error = failedText(source, desk.retryAt, now());
          }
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
    internetOff: false,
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

  const briefingsShelf = shelf<KeptBriefings>({
    key: "briefings",
    empty: NO_BRIEFINGS,
    read: (raw) => orNone(readBriefings(raw)),
    write: writeBriefings,
    show: (kept, problem) => {
      // A failed write says nothing here either, and the briefing just written stays on the page.
      if (kept === null || problem !== null) return;
      if (life === "opening") left = kept.asked;
      set({ briefings: { day: kept.day, week: kept.week } });
    },
    queue,
  });

  function changeSettings(change: Change<Settings>) {
    if (!state.ready) return;
    if (state.locked.settings) return set({ notice: SETTINGS_LOCKED });
    void settingsShelf.change(change);
    showSettings(change(state.settings), { notice: null });
  }

  function changeSaved(change: Change<readonly SavedStory[]>) {
    if (!state.ready) return;
    if (state.locked.saved) return set({ notice: SAVED_LOCKED });
    void savedShelf.change(change);
    set({ saved: change(state.saved), notice: null });
  }

  // --- reading feeds ---

  // These times are stored, so each may have been noted by a clock that has since been put right.

  /** When the wait the publisher asked for is over, or null when there is none. A function
   *  declaration, because a desk's shelf asks too. */
  function waitOf({ cache: { waitUntil } }: Desk): number | null {
    if (waitUntil === null) return null;
    const left = waitUntil - now();
    return left > 0 && left <= RETRY_MOST ? waitUntil : null;
  }

  /** It was at least `ms` ago, or never. A function declaration for the same reason. */
  function longAgo(at: number | null, ms: number): boolean {
    return at === null || Math.abs(now() - at) >= ms;
  }

  const isDue = (desk: Desk) =>
    waitOf(desk) === null &&
    now() >= desk.retryAt &&
    longAgo(desk.cache.checkedAt, desk.source.freshFor);

  const mayRefresh = (desk: Desk) =>
    waitOf(desk) === null &&
    longAgo(desk.cache.checkedAt, JUST_READ) &&
    longAgo(desk.cache.failedAt, JUST_FAILED);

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
    tellFocus();
  }

  /** Give PM's Focus the latest headlines, once every feed being read is in. */
  function tellFocus() {
    if (life !== "open" || !state.settings.started) return;
    if (desks.some((desk) => desk.busy !== null)) return;
    const lines = focusLines(state.stories, now());
    const text = JSON.stringify(lines);
    if (text === onFocus && !readSince) return;
    onFocus = text;
    readSince = false;
    // Beside the writes, so that PM waits for it too. A refusal costs Focus some lines, not the page.
    void queue(() => showOnFocus(lines));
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
      void desk.shelf.change(() => cache);
    };
    desk.busy = null;
    // Any other outcome shows that PM lets News out again, even that of a site that is down.
    const internetOff = got.kind === "off";
    if (internetOff !== state.internetOff) set({ internetOff });
    if (got.kind === "off") {
      // Not a failure of the source, so it stays due: asking PM again asks nothing of the publisher.
      desk.error = null;
    } else if (got.kind === "failed") {
      desk.error = got.text;
      desk.retryAt = now() + RETRY_LEAST;
      // Not when PM couldn't reach the site: that is no fault of its own, and may be over at the next
      // opening.
      if (got.answered) keep({ ...desk.cache, failedAt: now() });
    } else if (got.kind === "wait") {
      desk.error = waitText(desk.source, got.until, now());
      keep({ ...desk.cache, waitUntil: got.until });
    } else if (isOn(desk)) {
      desk.error = null;
      desk.retryAt = 0;
      keep(got.cache);
      readSince = true;
      set({ stories: storiesNow(state.settings) });
    }
    readNext();
    tellFocus();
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

  /** The name PM keeps an answer under. */
  const nameOf = ({ span, at }: Asked) => `${span}.${at}`;

  /** Write one briefing. False when that failed. */
  async function write(span: Span): Promise<boolean> {
    const at = now();
    const { messages, maxTokens, used } = briefingRequest(
      briefingStories(state.stories, span, at),
      span,
    );
    const stories = used.map(({ source, title, url }) => ({ source, title, url }));
    const asked: Asked = { span, at, stories };
    set({ writing: span, briefingError: null });
    // Noted before the model is asked. Without the note the next page couldn't read the answer, so
    // PM isn't told to keep it.
    const noted = (await briefingsShelf.change((kept) => ({ ...kept, asked }))) !== null;
    return finish(asked, async () =>
      life === "open" && state.settings.briefings
        ? complete(messages, maxTokens, noted ? nameOf(asked) : undefined)
        : null,
    );
  }

  /** Make the briefing that was asked for of its answer, or say what went wrong. False when it did. */
  async function finish(
    { span, at, stories }: Asked,
    answer: () => Promise<Completion | null>,
  ): Promise<boolean> {
    let briefing: Briefing | null = null;
    let problem = NO_POINTS;
    try {
      const got = await answer();
      const points = got === null ? [] : readBriefing(got.text, stories, got.truncated);
      if (got === null) problem = NOT_FINISHED;
      else if (points.length > 0) {
        briefing = makeBriefing({
          points,
          model: got.model,
          read: stories.length,
          cutShort: got.truncated,
          now: at,
        });
      }
    } catch (error) {
      problem = isNotAllowed(error) ? AI_OFF : reasonOf(error);
    }
    // The page has closed: the note stays, and with it the next page gets the answer.
    if (life !== "open") {
      set({ writing: null });
      return true;
    }
    // Turned off while the model was answering: nobody wants the answer any more.
    const wanted = state.settings.briefings;
    const written = wanted && briefing !== null ? { [span]: briefing } : {};
    void briefingsShelf.change((kept) => ({ ...kept, ...written, asked: null }));
    const failed = wanted && briefing === null;
    set({
      writing: null,
      briefings: { ...state.briefings, ...written },
      ...(failed ? { briefingError: { span, text: problem } } : {}),
    });
    return !failed;
  }

  /** Get the briefing that was still being written when News was last closed. */
  async function pickUp(asked: Asked): Promise<void> {
    if (state.settings.briefings) set({ writing: asked.span });
    await finish(asked, async () => {
      while (life === "open" && state.settings.briefings) {
        const got = await keptCompletion(nameOf(asked));
        if (got !== "running") return got;
        await new Promise<void>((again) => {
          askTimer = setTimer(again, ASK_AGAIN);
        });
      }
      return null;
    });
    left = null;
    void writeDue();
  }

  /** News may write a briefing by itself: it was told to, and the person hasn't just asked for one. */
  const mayWrite = () =>
    life === "open" &&
    state.settings.briefings &&
    state.settings.autoBriefings &&
    state.writing === null;

  /** Note that this span's briefing is about to be tried. False when it was tried already, here or in
   *  another window, or when that can't be known or can't be stored: then the model isn't asked. */
  async function noteTry(span: Span): Promise<boolean> {
    const at = now();
    let first = false;
    // Made again on top of what another window wrote, so the last answer is the one that counts.
    const kept = await briefingsShelf.change((was) => {
      first = !inThisSpan(was.tried[span], span, at);
      return first ? { ...was, tried: { ...was.tried, [span]: at } } : was;
    });
    return kept !== null && first;
  }

  /** News has opened and the last of its feeds is in: write the briefings that are due, if it was told
   *  to. Only then, because the person was told that it happens when they open News. */
  async function writeDue(): Promise<void> {
    if (!arriving || left !== null || desks.some((desk) => desk.busy !== null)) return;
    // None could be read, so there is only yesterday's news to sum up: wait for a round that can.
    const readable = desks.filter((desk) => desk.source.briefings && isOn(desk));
    if (state.internetOff) return;
    if (readable.length > 0 && readable.every((desk) => desk.error !== null)) return;
    arriving = false;
    for (const span of SPANS) {
      if (!mayWrite()) return;
      if (inThisSpan(state.briefings[span]?.writtenAt, span, now())) continue;
      if (briefingStories(state.stories, span, now()).length < BRIEFING_LEAST) continue;
      // Tried, and nothing came of it: then the week's isn't tried on that day either.
      if (!(await noteTry(span)) || !mayWrite()) return;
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
      if (left !== null) void pickUp(left);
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
      let seen: Promise<unknown>;
      do {
        seen = writes;
        await seen;
      } while (seen !== writes);
    },

    stop() {
      life = "stopped";
      clearTimer(timer);
      clearTimer(askTimer);
    },
  };
}
