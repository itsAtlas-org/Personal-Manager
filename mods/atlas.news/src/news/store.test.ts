// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store, over the real bridge to a fake PM with invented feeds and a clock the test moves: what is
// read and when, what is stored and what never is, and when the AI model is asked. The things that
// would hurt a person most are here: a saved story lost, a publisher asked too often, text sent to a
// model whose licence doesn't allow it, and a paid model asked again and again.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "../../../../src/kit/fakePm";
import { connectPm } from "../lib/pm";
import { memoryPm, page, refuse, rss, type Answer, type MemoryPm } from "../testing";
import { SOURCES, sourceOf } from "./sources";
import { createNewsStore, storyKey } from "./store";
import {
  NO_BRIEFINGS,
  NO_CACHE,
  SAVED_MOST,
  readBriefings,
  readCache,
  readSaved,
  writeBriefings,
  writeCache,
  writeSaved,
  writeSettings,
} from "./stored";
import {
  DAY,
  HOUR,
  MINUTE,
  type NewsState,
  type NewsStore,
  type SavedStory,
  type Settings,
  type SourceId,
  type Span,
  type Story,
} from "./types";

// Noon where the test runs: "today" is the day on the person's own clock.
const START = new Date(2026, 11, 24, 12).getTime();

let clock: FakeClock;
let pm: MemoryPm;
let store: NewsStore;
/** The first state that said it was ready: what the page draws first. */
let first: NewsState | null;
/** What each source's feed answers. One that isn't here answers with an empty feed. */
let feeds: Partial<Record<SourceId, Answer | (() => Answer)>>;

beforeEach(() => {
  clock = new FakeClock();
  clock.now = START;
  feeds = {};
});

afterEach(() => {
  store.stop();
  connectPm(null);
});

const askedSource = (args: unknown): SourceId => {
  const { url } = args as { url: string };
  const source = SOURCES.find((s) => s.feedUrl === url);
  if (!source) throw new Error(`No source reads ${url}.`);
  return source.id;
};

/** A store over a fake PM that holds `seed`, started, with everything it does by itself done. */
async function open(
  seed: Record<string, unknown> = {},
  answers: Record<string, Answer> = {},
): Promise<void> {
  pm = await memoryPm({
    seed,
    answers: {
      "net.fetch": (args: unknown) => {
        const answer = feeds[askedSource(args)] ?? page(rss([]));
        return typeof answer === "function" ? (answer as () => Answer)() : answer;
      },
      ...answers,
    },
  });
  store = createNewsStore({
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  first = null;
  store.subscribe(() => {
    if (store.get().ready) first ??= store.get();
  });
  await store.start();
  await quiet();
}

const quiet = () => pm.quiet();

/** Leave News for another part of PM and come back: PM waits for what is being stored, takes the page
 *  down, and the next one finds what was kept. */
async function reopen(answers: Record<string, Answer> = {}): Promise<void> {
  await store.idle();
  store.stop();
  await open(Object.fromEntries([...pm.storage].map(([key, row]) => [key, row.value])), answers);
}

/** The sources whose feeds were asked for, in order. */
const read = (): SourceId[] => pm.of("net.fetch").map((c) => askedSource(c.args));
const titles = (state: NewsState = store.get()) => state.stories.map((s) => s.title);
const stored = (key: string) => pm.storage.get(key)?.value;
const storedSaved = (): string[] => {
  const got = readSaved(stored("saved") ?? null);
  return got.kind === "ok" ? got.value.map((s) => s.title) : [];
};
/** The writes made to one key. */
const writes = (key: string) =>
  pm.of("storage.set").filter((c) => (c.args as { key: string }).key === key);

/** An answer the test gives when it wants to. */
function later(): { answer: Promise<Answer>; give: (answer: Answer) => void } {
  let give: (answer: Answer) => void = () => undefined;
  const answer = new Promise<Answer>((resolve) => {
    give = resolve;
  });
  return { answer, give };
}

const settings = (sources: SourceId[], more: Partial<Settings> = {}) =>
  writeSettings({ started: true, sources, briefings: false, autoBriefings: false, ...more });

const HOSTS: Record<SourceId, string> = {
  "global-voices": "globalvoices.org",
  "gov-uk": "www.gov.uk",
  pib: "www.pib.gov.in",
  "tldr-tech": "tldr.tech",
  eff: "www.eff.org",
  "tldr-ai": "tldr.tech",
  "arxiv-ai": "arxiv.org",
};

const slug = (title: string) => title.toLowerCase().replace(/ /g, "-");

function story(source: SourceId, title: string, time = START - HOUR): Story {
  const url = `https://${HOSTS[source]}/${slug(title)}`;
  return {
    id: `${source}|${url}`,
    source,
    title,
    url,
    excerpt: "",
    author: "",
    time,
    timeKind: "published",
  };
}

/** A feed with these stories in it, the first an hour old and each next one a minute older. */
const feedOf = (source: SourceId, ...names: string[]) =>
  page(
    rss(
      names.map((title, i) => ({
        title,
        url: `https://${HOSTS[source]}/${slug(title)}`,
        at: START - HOUR - i * MINUTE,
        text: `More about it: ${title}.`,
      })),
    ),
  );

const cache = (stories: Story[], checkedAt: number) =>
  writeCache({ ...NO_CACHE, checkedAt, stories });

const savedStory = (title: string): SavedStory => ({
  ...story("eff", title),
  sourceName: "EFF",
  savedAt: START - DAY,
});

describe("the first choice", () => {
  it("nothing is fetched or stored before it", async () => {
    await open();
    expect(store.get()).toMatchObject({ ready: true, settings: { started: false }, stories: [] });
    clock.advance(DAY);
    store.refresh();
    await quiet();
    expect(pm.of("net.fetch")).toEqual([]);
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("turns on its topics' sources and reads them, and the choice and the stories are kept", async () => {
    feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens");
    feeds.eff = feedOf("eff", "A right is upheld", "A form gets shorter");
    await open();
    store.begin({ topics: ["tech", "uk"], briefings: true });
    // At once, before any feed has answered.
    expect(store.get().settings).toEqual({
      started: true,
      sources: ["gov-uk", "tldr-tech", "eff"],
      briefings: true,
      autoBriefings: false,
    });
    expect(store.get().sources["gov-uk"].loading).toBe(true);
    expect(store.get().sources.pib.loading).toBe(false);
    await quiet();
    expect(read().sort()).toEqual(["eff", "gov-uk", "tldr-tech"]);
    expect(titles()).toEqual(["A bridge opens", "A right is upheld", "A form gets shorter"]);
    expect(store.get().sources.eff).toEqual({ loading: false, checkedAt: START, error: null });
    expect(stored("settings")).toEqual(
      settings(["gov-uk", "tldr-tech", "eff"], { briefings: true }),
    );
    const kept = readCache(stored(storyKey("eff")), sourceOf("eff"));
    expect(kept.kind === "ok" && kept.value.stories).toHaveLength(2);
  });
});

describe("when a feed is read", () => {
  const seed = (checkedAt: number) => ({
    settings: settings(["gov-uk"]),
    [storyKey("gov-uk")]: cache([story("gov-uk", "A bridge opens")], checkedAt),
  });

  it("not while it is fresh, and then once it is due, for as long as the page is open", async () => {
    await open(seed(START - 30 * MINUTE));
    expect(titles()).toEqual(["A bridge opens"]);
    expect(read()).toEqual([]);
    clock.advance(25 * MINUTE);
    await quiet();
    expect(read()).toEqual([]);
    clock.advance(10 * MINUTE);
    await quiet();
    expect(read()).toEqual(["gov-uk"]);
    clock.advance(65 * MINUTE);
    await quiet();
    expect(read()).toEqual(["gov-uk", "gov-uk"]);
  });

  it("the page isn't ready before it has what was kept, so it never looks empty first", async () => {
    await open(seed(START - 2 * HOUR));
    expect(first && titles(first)).toEqual(["A bridge opens"]);
    expect(first?.sources["gov-uk"]).toMatchObject({ checkedAt: START - 2 * HOUR, loading: true });
  });

  it("a time noted by a clock that ran far ahead doesn't stop it", async () => {
    await open(seed(START + 300 * DAY));
    expect(read()).toEqual(["gov-uk"]);
  });

  it("Refresh reads a fresh one too, unless it was read a moment ago", async () => {
    await open(seed(START - 30 * MINUTE));
    store.refresh();
    await quiet();
    expect(read()).toEqual(["gov-uk"]);
    clock.now += MINUTE;
    store.refresh();
    await quiet();
    expect(read()).toHaveLength(1);
    clock.now += MINUTE;
    store.refresh();
    store.refresh();
    await quiet();
    expect(read()).toHaveLength(2);
  });

  it("three at a time, and never two from one site", async () => {
    const waiting: { source: SourceId; give: () => void }[] = [];
    for (const { id } of SOURCES) {
      feeds[id] = () => {
        const { answer, give } = later();
        waiting.push({ source: id, give: () => give(page(rss([]))) });
        return answer;
      };
    }
    await open({ settings: settings(SOURCES.map((s) => s.id)) });
    const order: SourceId[] = [];
    while (waiting.length > 0) {
      const now = waiting.map((w) => w.source);
      expect(now.length).toBeLessThanOrEqual(3);
      expect(new Set(now.map((id) => HOSTS[id])).size).toBe(now.length);
      const next = waiting.pop();
      if (!next) break;
      order.push(next.source);
      next.give();
      await quiet();
    }
    expect(order.sort()).toEqual(SOURCES.map((s) => s.id).sort());
    expect(Object.values(store.get().sources).some((s) => s.loading)).toBe(false);
  });

  it("a key that can't be read doesn't stop the others", async () => {
    feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens");
    feeds.eff = feedOf("eff", "A right is upheld");
    const get = ({ key }: { key: string }) =>
      key === "settings"
        ? { value: settings(["gov-uk", "eff"]), revision: 1 }
        : key === "saved"
          ? { value: null, revision: 0 }
          : refuse("MOD-9001", "PM couldn't complete that call.");
    await open({}, { "storage.get": get });
    expect(titles()).toEqual(["A bridge opens", "A right is upheld"]);
    // Neither was read, so neither may be written.
    expect(pm.of("storage.set")).toEqual([]);
    expect(store.get().notice).toBeNull();
  });
});

describe("a feed that fails", () => {
  const down = { status: 500, headers: {}, bodyText: "" };

  it("is said beside its source, keeps its stories, and is tried again after 15 minutes", async () => {
    feeds["gov-uk"] = down;
    await open({
      settings: settings(["gov-uk"]),
      [storyKey("gov-uk")]: cache([story("gov-uk", "A bridge opens")], START - 2 * HOUR),
    });
    expect(store.get().sources["gov-uk"]).toEqual({
      loading: false,
      checkedAt: START - 2 * HOUR,
      error: "GOV.UK answered with an error (500).",
    });
    expect(titles()).toEqual(["A bridge opens"]);
    clock.advance(10 * MINUTE);
    await quiet();
    expect(read()).toHaveLength(1);
    feeds["gov-uk"] = feedOf("gov-uk", "A ferry returns");
    clock.advance(5 * MINUTE);
    await quiet();
    expect(read()).toHaveLength(2);
    expect(store.get().sources["gov-uk"].error).toBeNull();
    expect(titles().sort()).toEqual(["A bridge opens", "A ferry returns"]);
  });

  it("is tried again by hand after a moment, but not when the publisher asked for time", async () => {
    feeds["gov-uk"] = down;
    feeds.eff = { status: 429, headers: { "retry-after": "7200" }, bodyText: "" };
    await open({ settings: settings(["gov-uk", "eff"]) });
    // arXiv may block those who ask twice in 3 seconds.
    for (let press = 0; press < 5; press += 1) {
      clock.now += 1000;
      store.refresh();
      await quiet();
    }
    expect(read()).toEqual(["gov-uk", "eff"]);
    clock.now += 5000;
    store.refresh();
    await quiet();
    expect(read()).toEqual(["gov-uk", "eff", "gov-uk"]);
    expect(store.get().sources.eff.error).toMatch(/^EFF asked News to wait\./);
    // Off and on again is not a way round it.
    store.setSource("eff", false);
    store.setSource("eff", true);
    await quiet();
    expect(read().filter((id) => id === "eff")).toHaveLength(1);
    clock.now += 2 * HOUR;
    store.refresh();
    await quiet();
    expect(read().filter((id) => id === "eff")).toHaveLength(2);
  });

  it("is left alone for as long as it asked when News is closed and opened again", async () => {
    feeds.eff = { status: 429, headers: { "retry-after": "7200" }, bodyText: "" };
    const kept = {
      settings: settings(["eff"]),
      [storyKey("eff")]: cache([story("eff", "A right is upheld")], START - 3 * HOUR),
    };
    await open(kept);
    const said = store.get().sources.eff;
    expect(said.error).toMatch(/^EFF asked News to wait\./);
    const seed = () => ({ ...kept, [storyKey("eff")]: stored(storyKey("eff")) });
    store.stop();
    clock.now += HOUR;
    await open(seed());
    store.refresh();
    await quiet();
    expect(read()).toEqual([]);
    expect(store.get().sources.eff).toEqual(said);
    expect(titles()).toEqual(["A right is upheld"]);
    store.stop();
    clock.now += HOUR;
    feeds.eff = feedOf("eff", "A form gets shorter");
    await open(seed());
    expect(read()).toEqual(["eff"]);
    expect(store.get().sources.eff.error).toBeNull();
    expect(readCache(stored(storyKey("eff")), sourceOf("eff"))).toMatchObject({
      value: { waitUntil: null },
    });
  });

  it("isn't kept waiting for years by a clock that ran far ahead", async () => {
    const ahead = START + 300 * DAY;
    const waiting = writeCache({ ...NO_CACHE, waitUntil: ahead, failedAt: ahead });
    await open({ settings: settings(["eff"]), [storyKey("eff")]: waiting });
    expect(read()).toEqual(["eff"]);
  });

  it.each([
    ["an error", { status: 403, headers: {}, bodyText: "" }],
    ["too many requests, with no time", { status: 429, headers: {}, bodyText: "" }],
  ])("isn't asked again at every opening: %s", async (_name, answer) => {
    feeds.eff = answer;
    const seed = cache([story("eff", "A right is upheld")], START - 3 * HOUR);
    await open({ settings: settings(["eff"]), [storyKey("eff")]: seed });
    expect(read()).toEqual(["eff"]);
    for (let opening = 0; opening < 7; opening += 1) {
      clock.now += 2 * MINUTE;
      await reopen();
      expect(read()).toEqual([]);
      expect(titles()).toEqual(["A right is upheld"]);
      expect(store.get().sources.eff.error).toMatch(/^EFF .* after \d[^-]*\.$/);
    }
    // The page is open when the 15 minutes are up.
    feeds.eff = feedOf("eff", "A form gets shorter");
    clock.advance(5 * MINUTE);
    await quiet();
    expect(read()).toEqual(["eff"]);
    expect(store.get().sources.eff.error).toBeNull();
    await reopen();
    expect(store.get().sources.eff.error).toBeNull();
  });

  it("is asked again at the next opening, or by hand at once, when PM couldn't reach it", async () => {
    feeds.eff = refuse("MOD-6004", "PM couldn't reach that website in time.");
    await open({ settings: settings(["eff"]) });
    store.refresh();
    await quiet();
    expect(read()).toEqual(["eff", "eff"]);
    feeds.eff = feedOf("eff", "A right is upheld");
    await reopen();
    expect(titles()).toEqual(["A right is upheld"]);
  });
});

describe("with the internet off for News", () => {
  const off = refuse("MOD-2001", "That permission is off for this mod.");
  const errors = () => Object.values(store.get().sources).map((s) => s.error);
  const all = SOURCES.map((s) => s.id);

  it.each([
    ["it is off", off],
    ["PM asked, and there is no yes yet", refuse("MOD-2002", "This needs your permission first.")],
  ])("that is said once and not as each source's failure: %s", async (_name, answer) => {
    for (const id of all) feeds[id] = answer;
    const kept = cache([story("gov-uk", "A bridge opens")], START - 3 * HOUR);
    await open({ settings: settings(all), [storyKey("gov-uk")]: kept });
    expect(store.get().internetOff).toBe(true);
    expect(errors()).toEqual(all.map(() => null));
    expect(read().sort()).toEqual([...all].sort());
    expect(titles()).toEqual(["A bridge opens"]);
    // No site was asked, so none is noted as failed.
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("Refresh reads them all as soon as it is allowed", async () => {
    for (const id of all) feeds[id] = off;
    await open({ settings: settings(all) });
    feeds = { "gov-uk": feedOf("gov-uk", "A bridge opens") };
    store.refresh();
    await quiet();
    expect(store.get().internetOff).toBe(false);
    expect(titles()).toEqual(["A bridge opens"]);
    expect(Object.values(store.get().sources).every((s) => s.checkedAt === START)).toBe(true);
  });

  it("they are read without Refresh too, when News is opened again or stays open", async () => {
    feeds["gov-uk"] = off;
    await open({ settings: settings(["gov-uk"]) });
    await reopen();
    expect(store.get().internetOff).toBe(true);
    feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens");
    clock.advance(5 * MINUTE);
    await quiet();
    expect(store.get().internetOff).toBe(false);
    expect(titles()).toEqual(["A bridge opens"]);
  });

  it("a site that is down once it is allowed is that source's own failure again", async () => {
    feeds["gov-uk"] = off;
    await open({ settings: settings(["gov-uk"]) });
    feeds["gov-uk"] = refuse("MOD-6004", "PM couldn't reach that website in time.");
    store.refresh();
    await quiet();
    expect(store.get().internetOff).toBe(false);
    expect(store.get().sources["gov-uk"].error).toBe("PM couldn't reach that website in time.");
    // And the other way round: what was wrong with the site is not known any more.
    feeds["gov-uk"] = off;
    store.refresh();
    await quiet();
    expect(store.get().internetOff).toBe(true);
    expect(store.get().sources["gov-uk"].error).toBeNull();
  });
});

describe("turning a source off", () => {
  it("while it is being read: what comes back is neither shown nor kept", async () => {
    const { answer, give } = later();
    feeds["gov-uk"] = answer;
    const kept = cache([story("gov-uk", "A bridge opens")], START - 2 * HOUR);
    await open({ settings: settings(["gov-uk"]), [storyKey("gov-uk")]: kept });
    expect(store.get().sources["gov-uk"].loading).toBe(true);
    store.setSource("gov-uk", false);
    expect(store.get().sources["gov-uk"].loading).toBe(false);
    expect(titles()).toEqual([]);
    give(feedOf("gov-uk", "A ferry returns"));
    await quiet();
    expect(titles()).toEqual([]);
    expect(stored(storyKey("gov-uk"))).toEqual(kept);
    // Its kept stories are there again the moment it is back on.
    store.setSource("gov-uk", true);
    expect(titles()).toEqual(["A bridge opens"]);
  });

  it("and on again while it is being read: its site isn't asked twice at once", async () => {
    const { answer, give } = later();
    feeds["gov-uk"] = answer;
    await open({ settings: settings(["gov-uk"]) });
    store.setSource("gov-uk", false);
    store.setSource("gov-uk", true);
    await quiet();
    expect(read()).toEqual(["gov-uk"]);
    give(feedOf("gov-uk", "A bridge opens"));
    await quiet();
    expect(titles()).toEqual(["A bridge opens"]);
    expect(read()).toEqual(["gov-uk"]);
  });

  it("while it waits its turn: it is never contacted", async () => {
    const { answer, give } = later();
    feeds["tldr-tech"] = answer;
    await open({ settings: settings(["tldr-tech", "tldr-ai"]) });
    expect(read()).toEqual(["tldr-tech"]);
    store.setSource("tldr-ai", false);
    give(page(rss([])));
    await quiet();
    expect(read()).toEqual(["tldr-tech"]);
  });
});

describe("saved stories", () => {
  it("the latest is first, and what is stored is what is shown", async () => {
    await open({ saved: writeSaved([savedStory("An old one")]) });
    store.save(story("gov-uk", "A bridge opens"));
    store.save(story("gov-uk", "A bridge opens"));
    expect(store.get().saved[0]).toMatchObject({ sourceName: "GOV.UK", savedAt: START });
    await quiet();
    expect(storedSaved()).toEqual(["A bridge opens", "An old one"]);
    store.unsave(story("gov-uk", "A bridge opens").id);
    await quiet();
    expect(storedSaved()).toEqual(["An old one"]);
  });

  it("another window's saves are kept when this one writes later", async () => {
    await open({ saved: writeSaved([savedStory("An old one"), savedStory("A second")]) });
    pm.storage.set("saved", {
      value: writeSaved([savedStory("Theirs"), savedStory("An old one"), savedStory("A second")]),
      revision: 2,
    });
    store.save(story("gov-uk", "Ours"));
    store.unsave(savedStory("A second").id);
    await quiet();
    expect(storedSaved()).toEqual(["Ours", "Theirs", "An old one"]);
    expect(store.get().saved.map((s) => s.title)).toEqual(["Ours", "Theirs", "An old one"]);
    expect(store.get().notice).toBeNull();
  });

  it("gives up when another window never stops writing, and says so", async () => {
    await open({ saved: writeSaved([savedStory("An old one")]) });
    pm.answer("storage.set", refuse("MOD-4001", "Read it again."));
    store.save(story("gov-uk", "Ours"));
    await quiet();
    expect(writes("saved")).toHaveLength(4);
    expect(store.get().saved.map((s) => s.title)).toEqual(["An old one"]);
    expect(store.get().notice).toMatch(/^Your change wasn't saved\. /);
  });

  it("a save PM refuses is taken back and said, and one made meanwhile is not lost with it", async () => {
    await open();
    const first = later();
    const answers: Answer[] = [first.answer, { revision: 1 }];
    pm.answer("storage.set", () => answers.shift());
    store.save(story("gov-uk", "Refused"));
    await quiet();
    store.save(story("gov-uk", "Kept"));
    expect(store.get().saved.map((s) => s.title)).toEqual(["Kept", "Refused"]);
    first.give(refuse("MOD-3003", "This mod's storage is full."));
    await quiet();
    expect(store.get().saved.map((s) => s.title)).toEqual(["Kept"]);
    expect(writes("saved")).toHaveLength(2);
    expect(store.get().notice).toBe("Your change wasn't saved. This mod's storage is full.");
    store.dismissNotice();
    expect(store.get().notice).toBeNull();
  });

  it("quick changes are stored together, in one write of the newest", async () => {
    await open();
    for (const title of ["One", "Two", "Three"]) store.save(story("gov-uk", title));
    await store.idle();
    expect(writes("saved")).toHaveLength(1);
    expect(storedSaved()).toEqual(["Three", "Two", "One"]);
  });

  it("a full list takes no more, and drops none", async () => {
    const full = Array.from({ length: SAVED_MOST }, (_, i) => savedStory(`Story ${i}`));
    await open({ saved: writeSaved(full) });
    store.save(story("gov-uk", "One too many"));
    await quiet();
    expect(store.get().saved).toHaveLength(SAVED_MOST);
    expect(store.get().notice).toMatch(/500 saved stories/);
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("Undo keeps the name of a source that has left the catalogue", async () => {
    const gone: SavedStory = {
      ...savedStory("From before"),
      source: "old-paper" as SourceId,
      sourceName: "The Old Paper",
    };
    await open({ saved: writeSaved([gone]) });
    const [shown] = store.get().saved;
    store.unsave(shown.id);
    store.save(shown);
    await quiet();
    expect(store.get().saved).toMatchObject([
      { title: "From before", sourceName: "The Old Paper" },
    ]);
  });
});

it("news and briefings PM won't store are still shown, without a word", async () => {
  feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens", "A road closes", "A ferry returns");
  await open(
    { settings: settings(["gov-uk"], { briefings: true }) },
    {
      "storage.set": ({ key }: { key: string }) =>
        key === "settings" ? { revision: 2 } : refuse("MOD-3003", "This mod's storage is full."),
      "ai.complete": { text: "- A bridge opens. [1]" },
    },
  );
  store.writeBriefing("day");
  await quiet();
  // Off and on again draws them from what the page holds, with nothing read again.
  store.setSource("gov-uk", false);
  store.setSource("gov-uk", true);
  expect(titles()).toHaveLength(3);
  await quiet();
  expect(read()).toHaveLength(1);
  expect(store.get().briefings.day?.points).toHaveLength(1);
  expect(store.get().notice).toBeNull();
});

describe("what can't be read is never written over", () => {
  const change = () => {
    store.begin({ topics: ["uk"], briefings: true });
    store.setSource("eff", true);
    store.setBriefings(true);
  };

  it("settings from a version this one doesn't know", async () => {
    const theirs = { v: 9, everything: "different" };
    await open({ settings: theirs });
    expect(store.get()).toMatchObject({ ready: true, locked: { settings: true, saved: false } });
    change();
    expect(store.get().notice).toMatch(/can't be read/);
    expect(store.get().settings.started).toBe(false);
    await quiet();
    expect(stored("settings")).toEqual(theirs);
    expect(writes("settings")).toEqual([]);
    expect(pm.of("net.fetch")).toEqual([]);
  });

  it("settings PM refused to read", async () => {
    await open(
      {},
      {
        "storage.get": ({ key }: { key: string }) =>
          key === "settings" ? refuse("MOD-9001") : { value: null, revision: 0 },
      },
    );
    expect(store.get()).toMatchObject({ ready: true, locked: { settings: true, saved: false } });
    change();
    await quiet();
    expect(writes("settings")).toEqual([]);
  });

  it("saved stories, while the news still works", async () => {
    feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens");
    await open({ settings: settings(["gov-uk"]), saved: ["not", "ours"] });
    expect(store.get().locked).toEqual({ settings: false, saved: true });
    expect(titles()).toEqual(["A bridge opens"]);
    store.save(store.get().stories[0]);
    await quiet();
    expect(store.get().saved).toEqual([]);
    expect(store.get().notice).toMatch(/can't be read/);
    expect(stored("saved")).toEqual(["not", "ours"]);
  });

  it("also when it turns up in the middle of a change", async () => {
    await open();
    pm.storage.set("saved", { value: { v: 9 }, revision: 1 });
    store.save(story("gov-uk", "A bridge opens"));
    await quiet();
    expect(store.get()).toMatchObject({ saved: [], locked: { saved: true } });
    expect(stored("saved")).toEqual({ v: 9 });
  });
});

it("news and briefings that can't be read can be made again, so they are written over", async () => {
  feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens", "A road closes", "A ferry returns");
  const key = storyKey("gov-uk");
  const auto = { briefings: true, autoBriefings: true };
  await open(
    { settings: settings(["gov-uk"], auto), [key]: { v: 9 }, briefings: { v: 9 } },
    { "ai.complete": { text: "- A bridge opens. [1]" } },
  );
  expect(readCache(stored(key), sourceOf("gov-uk"))).toMatchObject({
    value: { checkedAt: START, stories: [{}, {}, {}] },
  });
  expect(readBriefings(stored("briefings"))).toMatchObject({
    value: { day: { writtenAt: START }, week: { writtenAt: START } },
  });
});

describe("settings", () => {
  it("whether News may ask the model by itself is kept, on and off", async () => {
    await open({ settings: settings(["gov-uk"], { briefings: true }) });
    for (const autoBriefings of [true, false]) {
      store.setAutoBriefings(autoBriefings);
      await quiet();
      expect(store.get().settings.autoBriefings).toBe(autoBriefings);
      expect(stored("settings")).toEqual(settings(["gov-uk"], { briefings: true, autoBriefings }));
    }
  });

  it("another window's choice is kept beside this one's, and its source is read here too", async () => {
    feeds.eff = feedOf("eff", "A right is upheld");
    await open({ settings: settings(["gov-uk"]) });
    pm.storage.set("settings", { value: settings(["gov-uk", "eff"]), revision: 2 });
    store.setBriefings(true);
    await quiet();
    expect(stored("settings")).toEqual(settings(["gov-uk", "eff"], { briefings: true }));
    expect(store.get().settings.sources).toEqual(["gov-uk", "eff"]);
    expect(titles()).toEqual(["A right is upheld"]);
  });

  it("a choice PM refuses to store goes back, and with it the source's stories", async () => {
    feeds.eff = feedOf("eff", "A right is upheld");
    await open({ settings: settings(["gov-uk"]) });
    pm.answer("storage.set", refuse("MOD-3003", "This mod's storage is full."));
    store.setSource("eff", true);
    await quiet();
    expect(store.get().settings.sources).toEqual(["gov-uk"]);
    expect(titles()).toEqual([]);
    expect(store.get().notice).toBe("Your change wasn't saved. This mod's storage is full.");
  });
});

describe("briefings", () => {
  const ON = { briefings: true };
  const AUTO = { briefings: true, autoBriefings: true };
  const reply = (text: string) => ({ text, truncated: false, model: "a/model" });
  const GOOD = reply("- Two bridges have opened. [1, 2]\n- A ferry is back. [3]");
  const three = () => feedOf("gov-uk", "A bridge opens", "Another bridge opens", "A ferry returns");
  /** What the model was asked for, in order. */
  const asked = (): Span[] =>
    pm
      .of("ai.complete")
      .map((c) => (JSON.stringify(c.args).includes("from the last 24 hours") ? "day" : "week"));

  it("one is written from the stories, shown, and kept", async () => {
    feeds["gov-uk"] = three();
    const { answer, give } = later();
    await open({ settings: settings(["gov-uk"], ON) }, { "ai.complete": () => answer });
    expect(pm.of("ai.complete")).toEqual([]);
    store.writeBriefing("day");
    store.writeBriefing("week");
    await quiet();
    expect(store.get().writing).toBe("day");
    give(GOOD);
    await quiet();
    expect(pm.of("ai.complete")).toHaveLength(1);
    expect(store.get()).toMatchObject({ writing: null, briefingError: null });
    expect(store.get().briefings.day).toMatchObject({
      writtenAt: START,
      model: "a/model",
      read: 3,
      cutShort: false,
      points: [
        { topic: "uk", refs: [{ title: "A bridge opens" }, { title: "Another bridge opens" }] },
        { topic: "uk", refs: [{ title: "A ferry returns" }] },
      ],
    });
    // Asked for by hand, so it doesn't count as News's own try.
    const { day } = store.get().briefings;
    expect(stored("briefings")).toEqual({ v: 1, day, week: null, tried: {} });
  });

  it("when it fails the old one stays, and the page says why", async () => {
    feeds["gov-uk"] = three();
    await open({ settings: settings(["gov-uk"], ON) }, { "ai.complete": GOOD });
    store.writeBriefing("day");
    await quiet();
    const old = store.get().briefings.day;
    expect(old).not.toBeNull();
    for (const [answer, text] of [
      [refuse("MOD-3004", "This mod has reached its monthly AI limit."), /^This mod has reached/],
      [
        refuse("MOD-2001", "That permission is off for this mod."),
        /^News can't use your AI model yet/,
      ],
      [
        refuse("MOD-2002", "This needs your permission first (ai)."),
        /^News can't use your AI model yet/,
      ],
      [reply("I can't help with that."), /^The model's answer couldn't be used\. Try again\.$/],
    ] as const) {
      pm.answer("ai.complete", answer);
      store.writeBriefing("day");
      await quiet();
      expect(store.get().briefingError?.span).toBe("day");
      expect(store.get().briefingError?.text).toMatch(text);
      expect(store.get().briefings.day).toBe(old);
      expect(store.get().writing).toBeNull();
    }
  });

  it("the model isn't asked when briefings are off, or there is too little to sum up", async () => {
    feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens", "Another bridge opens");
    await open({ settings: settings(["gov-uk"]) }, { "ai.complete": GOOD });
    store.writeBriefing("day");
    expect(store.get().briefingError).toBeNull();
    store.setBriefings(true);
    store.writeBriefing("day");
    await quiet();
    expect(store.get().briefingError).toEqual({
      span: "day",
      text: "There aren't enough stories yet for a briefing.",
    });
    expect(pm.of("ai.complete")).toEqual([]);
  });

  it("turned off while one is being written: it is thrown away", async () => {
    feeds["gov-uk"] = three();
    const { answer, give } = later();
    await open({ settings: settings(["gov-uk"], ON) }, { "ai.complete": () => answer });
    store.writeBriefing("day");
    await quiet();
    store.setBriefings(false);
    give(GOOD);
    await quiet();
    expect(store.get()).toMatchObject({ writing: null, briefings: { day: null, week: null } });
    expect(stored("briefings")).toEqual({ v: 1, day: null, week: null, tried: {} });
  });

  describe("when News is closed while one is being written", () => {
    const never = () => new Promise(() => undefined);
    /** The name the model was asked to keep the answer under. */
    const name = () => (pm.of("ai.complete")[0].args as { keep: string }).keep;
    /** The names PM was asked for an answer under. */
    const names = () => pm.of("ai.kept").map((c) => (c.args as { keep: string }).keep);

    /** Ask for today's briefing and leave before it is there. Gives the name it is kept under. */
    async function leave(more: Partial<Settings> = ON): Promise<string> {
      feeds["gov-uk"] = three();
      await open({ settings: settings(["gov-uk"], more) }, { "ai.complete": never });
      if (store.get().writing === null) store.writeBriefing("day");
      await quiet();
      return name();
    }

    it("the next page waits for it, and has it with the stories it was made from", async () => {
      const keep = await leave();
      clock.now += 2 * MINUTE;
      // Other news by now: the answer's numbers still name the stories the model was given.
      feeds["gov-uk"] = feedOf("gov-uk", "Something else", "And more", "And again");
      let answer: Answer = { running: true };
      await reopen({ "ai.kept": () => answer });
      expect(store.get()).toMatchObject({ ready: true, writing: "day" });
      expect(names()).toEqual([keep]);
      clock.advance(3_000);
      await quiet();
      expect(names()).toEqual([keep, keep]);
      expect(store.get().writing).toBe("day");
      answer = GOOD;
      clock.advance(3_000);
      await quiet();
      expect(store.get()).toMatchObject({ writing: null, briefingError: null });
      const { day } = store.get().briefings;
      expect(day).toMatchObject({
        writtenAt: START,
        read: 3,
        points: [
          { refs: [{ title: "A bridge opens" }, { title: "Another bridge opens" }] },
          { refs: [{ title: "A ferry returns" }] },
        ],
      });
      expect(stored("briefings")).toEqual({ v: 1, day, week: null, tried: {} });
      // It has been picked up: nothing is asked again, now or at the next opening.
      clock.advance(MINUTE);
      await reopen();
      expect(names()).toEqual([]);
      expect(pm.of("ai.complete")).toEqual([]);
      expect(store.get().briefings.day).toEqual(day);
    });

    it("one News began by itself is picked up first, and then the week's is written", async () => {
      await leave(AUTO);
      await reopen({ "ai.kept": GOOD, "ai.complete": GOOD });
      expect(asked()).toEqual(["week"]);
      expect(store.get().briefings).toMatchObject({ day: { read: 3 }, week: { read: 3 } });
    });

    it.each<[string, Answer, RegExp]>([
      ["PM was closed in between", null, /^The last briefing wasn't finished\./],
      [
        "the model failed",
        refuse("MOD-5006", "The AI model didn't answer."),
        /^The AI model didn't/,
      ],
      ["the answer can't be used", reply("I can't help."), /^The model's answer couldn't be used/],
    ])("the page says so, once, when %s", async (_name, answer, text) => {
      await leave();
      await reopen({ "ai.kept": answer });
      expect(store.get().writing).toBeNull();
      expect(store.get().briefingError).toMatchObject({ span: "day" });
      expect(store.get().briefingError?.text).toMatch(text);
      await reopen({ "ai.kept": answer });
      expect(names()).toEqual([]);
      expect(store.get().briefingError).toBeNull();
    });

    it("leaving again while the page waits loses nothing", async () => {
      const keep = await leave();
      await reopen({ "ai.kept": { running: true } });
      await reopen({ "ai.kept": GOOD });
      expect(names()).toEqual([keep]);
      expect(store.get().briefings.day?.points).toHaveLength(2);
    });

    it("it is let go when briefings were turned off", async () => {
      await leave();
      store.setBriefings(false);
      await reopen({ "ai.kept": GOOD });
      expect(names()).toEqual([]);
      expect(store.get()).toMatchObject({ writing: null, briefings: { day: null } });
      expect(stored("briefings")).toEqual({ v: 1, day: null, week: null, tried: {} });
    });

    it("PM isn't told to keep an answer that the next page couldn't read", async () => {
      feeds["gov-uk"] = three();
      const full = refuse("MOD-3003", "This mod's storage is full.");
      const seed = { settings: settings(["gov-uk"], ON) };
      await open(seed, { "ai.complete": GOOD, "storage.set": full });
      store.writeBriefing("day");
      await quiet();
      expect(pm.of("ai.complete")[0].args).not.toHaveProperty("keep");
      expect(store.get().briefings.day?.points).toHaveLength(2);
    });
  });

  it("a model is only ever given text whose licence allows it", async () => {
    for (const { id, briefings } of SOURCES) {
      const mark = briefings ? "FREE" : "CLOSED";
      feeds[id] = feedOf(id, `${mark} one ${id}`, `${mark} two ${id}`, `${mark} three ${id}`);
    }
    await open(
      {
        settings: settings(
          SOURCES.map((s) => s.id),
          AUTO,
        ),
      },
      { "ai.complete": GOOD },
    );
    store.writeBriefing("day");
    await quiet();
    store.writeBriefing("week");
    await quiet();
    // Two by themselves and two by hand, on a page that does show the closed stories.
    const sent = pm.of("ai.complete").map((c) => JSON.stringify(c.args));
    expect(sent).toHaveLength(4);
    expect(titles().filter((t) => t.startsWith("CLOSED"))).not.toHaveLength(0);
    for (const text of sent) {
      expect(text).toContain("FREE one gov-uk");
      expect(text).not.toContain("CLOSED");
      expect(text).not.toMatch(/Press Information Bureau|TLDR|pib|tldr/);
    }
  });

  describe("by themselves", () => {
    it("today's and then the week's, once every feed is in, and not again", async () => {
      feeds["gov-uk"] = three();
      const slow = later();
      feeds.eff = slow.answer;
      await open({ settings: settings(["gov-uk", "eff"], AUTO) }, { "ai.complete": GOOD });
      expect(titles()).toHaveLength(3);
      expect(pm.of("ai.complete")).toEqual([]);
      slow.give(feedOf("eff", "A right is upheld"));
      await quiet();
      expect(pm.of("ai.complete")).toHaveLength(2);
      const { day, week } = store.get().briefings;
      expect([day?.read, week?.read]).toEqual([4, 4]);
      // More rounds write nothing.
      store.refresh();
      clock.advance(3 * HOUR);
      await quiet();
      // Past midnight there is a new day to sum up, but nobody has opened News on it.
      clock.advance(12 * HOUR);
      await quiet();
      expect(read().length).toBeGreaterThan(4);
      expect(pm.of("ai.complete")).toHaveLength(2);
    });

    it("when News is opened with nothing to read, but not one that is written already", async () => {
      const stories = ["One", "Two", "Three"].map((title) => story("gov-uk", title));
      const kept = cache(stories, START - MINUTE);
      await open(
        { settings: settings(["gov-uk"], AUTO), [storyKey("gov-uk")]: kept },
        { "ai.complete": GOOD },
      );
      expect(read()).toEqual([]);
      expect(pm.of("ai.complete")).toHaveLength(2);
      const written = stored("briefings");
      store.stop();
      await open(
        { settings: settings(["gov-uk"], AUTO), [storyKey("gov-uk")]: kept, briefings: written },
        { "ai.complete": GOOD },
      );
      expect(pm.of("ai.complete")).toEqual([]);
      expect(store.get().briefings.day).not.toBeNull();
    });

    it("a failure is said, and not tried again while News stays open", async () => {
      feeds["gov-uk"] = three();
      const no = refuse("MOD-5006", "The AI model didn't answer.");
      await open({ settings: settings(["gov-uk"], AUTO) }, { "ai.complete": no });
      expect(pm.of("ai.complete")).toHaveLength(1);
      expect(store.get().briefingError).toEqual({
        span: "day",
        text: "The AI model didn't answer.",
      });
      clock.advance(5 * HOUR);
      await quiet();
      store.refresh();
      await quiet();
      expect(read().length).toBeGreaterThan(1);
      expect(pm.of("ai.complete")).toHaveLength(1);
    });

    it.each<[string, Answer]>([
      ["the answer can't be used", reply("Here is the news. Two bridges have opened.")],
      ["the person leaves before it is there", () => new Promise(() => undefined)],
      ["PM refuses", refuse("MOD-5004", "PM has no AI model to answer with.")],
    ])("one try, however often News is opened that day, when %s", async (_name, answer) => {
      feeds["gov-uk"] = three();
      await open({ settings: settings(["gov-uk"], AUTO) }, { "ai.complete": answer });
      expect(asked()).toEqual(["day"]);
      for (let opening = 0; opening < 9; opening += 1) {
        clock.now += 5 * MINUTE;
        await reopen({ "ai.complete": answer });
        expect(asked()).toEqual([]);
      }
      // By hand it can be had at any time.
      await reopen({ "ai.complete": GOOD });
      store.writeBriefing("day");
      await quiet();
      expect(store.get().briefings.day?.points).toHaveLength(2);
    });

    it.each<[string, Partial<Record<Span, number>>, Span[]]>([
      ["never", {}, ["day", "week"]],
      ["earlier today, so the week's is left alone too", { day: START - HOUR }, []],
      ["this very moment", { day: START }, []],
      ["late last night", { day: START - 13 * HOUR }, ["day", "week"]],
      ["less than 7 days ago", { week: START - 7 * DAY + 1 }, ["day"]],
      ["7 days ago", { week: START - 7 * DAY }, ["day", "week"]],
      [
        "in the future, by a clock since put right",
        { day: START + 300 * DAY, week: START + 300 * DAY },
        ["day", "week"],
      ],
    ])("when News last tried: %s", async (_name, tried, spans) => {
      feeds["gov-uk"] = three();
      const briefings = writeBriefings({ ...NO_BRIEFINGS, tried });
      await open({ settings: settings(["gov-uk"], AUTO), briefings }, { "ai.complete": GOOD });
      expect(asked()).toEqual(spans);
    });

    it("the try is stored before the model is asked, and without that it isn't asked", async () => {
      feeds["gov-uk"] = three();
      const seen: unknown[] = [];
      const answer = () => {
        seen.push(stored("briefings"));
        return GOOD;
      };
      const seed = { settings: settings(["gov-uk"], AUTO) };
      await open(seed, { "ai.complete": answer });
      expect(seen).toMatchObject([
        { day: null, tried: { day: START } },
        { day: { writtenAt: START }, week: null, tried: { day: START, week: START } },
      ]);
      store.stop();
      const full = refuse("MOD-3003", "This mod's storage is full.");
      await open(seed, { "ai.complete": answer, "storage.set": full });
      expect(titles()).toHaveLength(3);
      expect(asked()).toEqual([]);
    });

    it.each<[string, () => void, Span[]]>([
      ["turns that off", () => store.setAutoBriefings(false), []],
      ["asks for one by hand", () => store.writeBriefing("week"), ["week"]],
    ])("not when the person %s while the try is being stored", async (_name, act, spans) => {
      feeds["gov-uk"] = three();
      const { answer, give } = later();
      const set = ({ key }: { key: string }) => (key === "briefings" ? answer : { revision: 2 });
      await open(
        { settings: settings(["gov-uk"], AUTO) },
        { "ai.complete": () => new Promise(() => undefined), "storage.set": set },
      );
      act();
      give({ revision: 1 });
      await quiet();
      expect(asked()).toEqual(spans);
    });

    it("not when another window has just tried", async () => {
      const { answer, give } = later();
      feeds["gov-uk"] = answer;
      await open({ settings: settings(["gov-uk"], AUTO) }, { "ai.complete": GOOD });
      const theirs = writeBriefings({ ...NO_BRIEFINGS, tried: { day: START - MINUTE } });
      pm.storage.set("briefings", { value: theirs, revision: 1 });
      give(three());
      await quiet();
      expect(titles()).toHaveLength(3);
      expect(asked()).toEqual([]);
    });

    it("not from yesterday's news when no source could be read, but once one can", async () => {
      const old = ["One", "Two", "Three"].map((t) => story("gov-uk", t, START - 17 * HOUR));
      const down = refuse("MOD-6004", "PM couldn't reach that website in time.");
      feeds["gov-uk"] = down;
      // PIB's text is never in a briefing, so that it can be read is no help.
      feeds.pib = feedOf("pib", "A release");
      await open(
        {
          settings: settings(["gov-uk", "pib"], AUTO),
          [storyKey("gov-uk")]: cache(old, START - 16 * HOUR),
        },
        { "ai.complete": GOOD },
      );
      expect(titles()).toHaveLength(4);
      expect(asked()).toEqual([]);
      feeds["gov-uk"] = three();
      clock.advance(15 * MINUTE);
      await quiet();
      expect(asked()).toEqual(["day", "week"]);
      expect(store.get().briefings.day?.read).toBe(6);
    });

    it("not while the internet is off for News, but as soon as it is allowed", async () => {
      const old = ["One", "Two", "Three"].map((t) => story("gov-uk", t, START - 17 * HOUR));
      feeds["gov-uk"] = refuse("MOD-2001", "That permission is off for this mod.");
      await open(
        {
          settings: settings(["gov-uk"], AUTO),
          [storyKey("gov-uk")]: cache(old, START - 16 * HOUR),
        },
        { "ai.complete": GOOD },
      );
      expect(titles()).toHaveLength(3);
      expect(asked()).toEqual([]);
      feeds["gov-uk"] = three();
      store.refresh();
      await quiet();
      expect(asked()).toEqual(["day", "week"]);
    });

    it("too few stories is not a failure: nothing is asked and nothing is said", async () => {
      feeds["gov-uk"] = feedOf("gov-uk", "A bridge opens");
      await open({ settings: settings(["gov-uk"], AUTO) }, { "ai.complete": GOOD });
      expect(store.get().briefingError).toBeNull();
      expect(pm.of("ai.complete")).toEqual([]);
    });

    it("not while the person's own is being written", async () => {
      feeds["gov-uk"] = three();
      const slow = later();
      feeds.eff = slow.answer;
      const { answer, give } = later();
      await open({ settings: settings(["gov-uk", "eff"], AUTO) }, { "ai.complete": () => answer });
      store.writeBriefing("week");
      slow.give(page(rss([])));
      await quiet();
      give(GOOD);
      await quiet();
      expect(pm.of("ai.complete")).toHaveLength(1);
      expect(store.get().briefings).toMatchObject({ day: null, week: { read: 3 } });
    });

    it("not the week's, when briefings are turned off while today's is being written", async () => {
      feeds["gov-uk"] = three();
      const { answer, give } = later();
      await open({ settings: settings(["gov-uk"], AUTO) }, { "ai.complete": () => answer });
      expect(store.get().writing).toBe("day");
      store.setBriefings(false);
      give(GOOD);
      await quiet();
      expect(pm.of("ai.complete")).toHaveLength(1);
      expect(store.get().briefings).toEqual({ day: null, week: null });
    });

    it("not when the stored ones couldn't be read: one may be written already", async () => {
      feeds["gov-uk"] = three();
      const get = ({ key }: { key: string }) =>
        key === "briefings"
          ? refuse("MOD-9001")
          : { value: key === "settings" ? settings(["gov-uk"], AUTO) : null, revision: 0 };
      await open({}, { "storage.get": get, "ai.complete": GOOD });
      expect(titles()).toHaveLength(3);
      expect(pm.of("ai.complete")).toEqual([]);
    });
  });
});

describe("the state", () => {
  it("is the same object until something changes, and a listener hears every change", async () => {
    await open({ settings: settings(["gov-uk"]) });
    const before = store.get();
    let heard = 0;
    const leave = store.subscribe(() => {
      heard += 1;
    });
    // The five minutes' look finds nothing due.
    clock.advance(6 * MINUTE);
    store.dismissNotice();
    await quiet();
    expect(store.get()).toBe(before);
    expect(heard).toBe(0);
    store.save(story("gov-uk", "A bridge opens"));
    expect(store.get()).not.toBe(before);
    expect(before.saved).toEqual([]);
    expect(heard).toBe(1);
    leave();
    store.unsave(story("gov-uk", "A bridge opens").id);
    expect(heard).toBe(1);
  });
});

describe("stop", () => {
  it("ends the readings, but what the person did is still stored", async () => {
    const { answer, give } = later();
    feeds["gov-uk"] = answer;
    await open({ settings: settings(["gov-uk", "eff"]) });
    store.save(story("eff", "A right is upheld"));
    store.stop();
    give(feedOf("gov-uk", "A bridge opens"));
    await store.idle();
    await quiet();
    expect(storedSaved()).toEqual(["A right is upheld"]);
    expect(titles()).toEqual([]);
    expect(clock.waiting).toBe(0);
    store.refresh();
    clock.advance(DAY);
    await quiet();
    expect(read()).toEqual(["gov-uk", "eff"]);
  });
});

describe("the headlines on Focus", () => {
  const sent = () =>
    pm
      .of("focus.panel.set")
      .map((c) => (c.args as { items: { text: string }[] }).items.map((l) => l.text));
  const took = { "focus.panel.set": { count: 1 } };

  it("are sent once what was due is read, and not before anything was chosen", async () => {
    await open({}, took);
    expect(sent()).toEqual([]);
    feeds["gov-uk"] = page(rss([{ title: "A new timetable", url: "https://www.gov.uk/t" }]));
    feeds.eff = page(rss([{ title: "A court case", url: "https://www.eff.org/c" }]));
    store.begin({ topics: ["uk"], briefings: false });
    await quiet();
    expect(sent()).toEqual([["A new timetable"]]);
    // Another source on, and off again.
    store.setSource("eff", true);
    await quiet();
    expect(sent().pop()?.sort()).toEqual(["A court case", "A new timetable"]);
    store.setSource("eff", false);
    await quiet();
    expect(sent().pop()).toEqual(["A new timetable"]);
    expect(sent()).toHaveLength(3);
  });

  it("are sent again when a feed was read, so that Focus says how old they are", async () => {
    feeds["gov-uk"] = page(rss([{ title: "A new timetable", url: "https://www.gov.uk/t" }]));
    await open({ settings: settings(["gov-uk"]) }, took);
    clock.advance(HOUR + 5 * MINUTE);
    await quiet();
    expect(sent()).toEqual([["A new timetable"], ["A new timetable"]]);
    // A feed that can't be read says nothing about how old they are.
    feeds["gov-uk"] = refuse("MOD-6001");
    clock.advance(HOUR + 5 * MINUTE);
    await quiet();
    expect(sent()).toHaveLength(2);
  });

  it("cost the page nothing when PM won't take them", async () => {
    feeds["gov-uk"] = page(rss([{ title: "A new timetable", url: "https://www.gov.uk/t" }]));
    await open({ settings: settings(["gov-uk"]) }, { "focus.panel.set": refuse("MOD-1003") });
    expect(titles()).toEqual(["A new timetable"]);
    expect(store.get().notice).toBeNull();
  });
});
