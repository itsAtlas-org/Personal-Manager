// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what is stored. What was written comes back the same; what this mod would never have
// written is refused or dropped, a piece at a time, and nothing in it can make the page throw.

import { describe, expect, it } from "vitest";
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
  type FeedCache,
  type Read,
} from "./stored";
import { sourceOf } from "./sources";
import type { Briefing, SavedStory, Settings, Story } from "./types";
import { whenText } from "./when";

const NOW = Date.UTC(2026, 11, 24, 12);
const EFF = sourceOf("eff");

/** What storage gives back: the value after a trip through JSON. */
const stored = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

function value<T>(read: Read<T>): T {
  if (read.kind !== "ok") throw new Error(`read as ${read.kind}`);
  return read.value;
}

const story = (more: Partial<Story> = {}): Story => {
  const url = more.url ?? "https://www.eff.org/a";
  const source = more.source ?? "eff";
  return {
    id: `${source}|${url}`,
    source,
    title: "Court rules on phone searches",
    url,
    excerpt: "The court said no.",
    author: "A. Writer",
    time: NOW,
    timeKind: "published",
    ...more,
  };
};

const saved = (more: Partial<SavedStory> = {}): SavedStory => ({
  ...story(more),
  sourceName: "EFF",
  savedAt: NOW,
  ...more,
});

const cache = (more: Partial<FeedCache> = {}): FeedCache => ({
  etag: 'W/"abc"',
  lastModified: "Thu, 24 Dec 2026 10:00:00 GMT",
  checkedAt: NOW,
  waitUntil: null,
  failedAt: null,
  stories: [story()],
  ...more,
});

const briefing = (more: Partial<Briefing> = {}): Briefing => ({
  writtenAt: NOW,
  model: "a-model",
  read: 12,
  cutShort: false,
  points: [
    {
      topic: "tech",
      text: "A court ruled on phone searches.",
      refs: [{ source: "eff", title: "Court rules", url: "https://www.eff.org/a" }],
    },
  ],
  ...more,
});

/** Read one story back from a cache of the EFF's. */
const readBack = (fields: Record<string, unknown>): Story | undefined =>
  value(readCache({ v: 1, ...cache(), stories: [{ ...story(), ...fields }] }, EFF)).stories[0];

describe("every stored value", () => {
  const readers: [string, (raw: unknown) => Read<unknown>, unknown][] = [
    ["settings", readSettings, writeSettings(NO_SETTINGS)],
    ["saved stories", readSaved, writeSaved([saved()])],
    ["briefings", readBriefings, writeBriefings({ ...NO_BRIEFINGS, day: briefing() })],
    ["a cache", (raw) => readCache(raw, EFF), writeCache(cache())],
  ];

  it.each(readers)("tells nothing stored from something it can't read: %s", (_, read, good) => {
    expect(read(null)).toEqual({ kind: "none" });
    expect(read(stored(good)).kind).toBe("ok");
    for (const bad of [{ ...(good as object), v: 2 }, {}, [], "text", 1, true, undefined]) {
      expect(read(bad)).toEqual({ kind: "unreadable" });
    }
  });
});

describe("settings", () => {
  const settings: Settings = {
    started: true,
    sources: ["gov-uk", "eff"],
    briefings: true,
    autoBriefings: false,
  };

  it("come back as they were written", () => {
    expect(value(readSettings(stored(writeSettings(settings))))).toEqual(settings);
  });

  it("drop a source the catalogue doesn't have, and keep its order", () => {
    const raw = { v: 1, ...settings, sources: ["eff", "gone", 7, null, "gov-uk", "eff"] };
    expect(value(readSettings(raw)).sources).toEqual(["gov-uk", "eff"]);
  });

  it.each([
    { started: "yes" },
    { sources: { eff: true } },
    { briefings: 1 },
    { autoBriefings: null },
  ])("are unreadable with %j", (wrong) => {
    expect(readSettings({ v: 1, ...settings, ...wrong }).kind).toBe("unreadable");
  });
});

describe("a cached story", () => {
  it("comes back as it was written, with what goes back to the publisher", () => {
    expect(value(readCache(stored(writeCache(cache())), EFF))).toEqual(cache());
  });

  it("isn't needed: a source that was never read can still have asked for a wait, or failed", () => {
    const waiting = { ...NO_CACHE, waitUntil: NOW + 1, failedAt: NOW };
    expect(value(readCache(stored(writeCache(waiting)), EFF))).toEqual(waiting);
    // Nonsense is neither.
    for (const nonsense of [undefined, "soon", 9e15]) {
      const raw = { v: 1, ...cache(), waitUntil: nonsense, failedAt: nonsense };
      expect(value(readCache(raw, EFF))).toEqual(cache());
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["no title", { title: "  " }],
    ["a title that is not text", { title: ["a"] }],
    ["another source", { source: "gov-uk" }],
    ["a time of nothing", { time: 0 }],
    ["a time no date can hold", { time: 9e15 }],
    ["a time as text", { time: "2026-12-24" }],
    ["an unknown kind of time", { timeKind: "guessed" }],
    ["an http address", { url: "http://www.eff.org/a" }],
    ["a script address", { url: "javascript:alert(1)" }],
    ["another site", { url: "https://example.org/a" }],
    ["a site that only starts like it", { url: "https://www.eff.org.example.org/a" }],
    ["another port", { url: "https://www.eff.org:8443/a" }],
    ["a user name before the host", { url: "https://www.eff.org@example.org/a" }],
    ["a password", { url: "https://a:b@www.eff.org/a" }],
    ["a space in the address", { url: "https://www.eff.org/a b" }],
    ["an address that is too long", { url: `https://www.eff.org/${"a".repeat(2048)}` }],
  ])("is dropped with %s", (_, wrong) => {
    expect(readBack(wrong)).toBeUndefined();
  });

  it("has its text cut to the feed's own caps, never inside a character", () => {
    const long = readBack({
      title: "t".repeat(499) + "\u{1f600}",
      excerpt: "e".repeat(300),
      author: "a".repeat(300),
    });
    expect(long?.title).toBe(`${"t".repeat(499)}\u2026`);
    expect(long?.excerpt).toHaveLength(280);
    expect(long?.author).toHaveLength(120);
  });

  it("has the id its feed would give it, whatever is stored, and stands once", () => {
    const raw = { v: 1, ...cache(), stories: [{ ...story(), id: "x" }, story({ title: "Again" })] };
    const { stories } = value(readCache(raw, EFF));
    expect(stories).toEqual([story()]);
  });
});

describe("a cache", () => {
  it("forgets the publisher's marks once a story was dropped, so the feed is read whole again", () => {
    const raw = { v: 1, ...cache(), stories: [story(), { title: "half a story" }, null] };
    const read = value(readCache(raw, EFF));
    expect(read.stories).toHaveLength(1);
    expect([read.etag, read.lastModified]).toEqual(["", ""]);
  });

  it.each([null, 7, "caf\u00e9", "a\r\nx-other: 1", "a".repeat(1025)])(
    "never sends back a mark like %j",
    (etag) => {
      const read = value(readCache({ v: 1, ...cache(), etag }, EFF));
      expect(read.etag).toBe("");
      expect(read.lastModified).toBe(cache().lastModified);
    },
  );

  it.each([{ checkedAt: "now" }, { checkedAt: -1 }, { stories: null }])(
    "is unreadable with %j",
    (wrong) => {
      expect(readCache({ v: 1, ...cache(), ...wrong }, EFF).kind).toBe("unreadable");
    },
  );
});

describe("saved stories", () => {
  it("come back in the order they were written", () => {
    const list = [saved(), saved({ source: "pib", url: "https://pib.gov.in/b", savedAt: NOW - 1 })];
    expect(value(readSaved(stored(writeSaved(list))))).toEqual(list);
  });

  it("outlive their source, and still have a time to show", () => {
    const raw = {
      ...saved(),
      source: "gone-away",
      sourceName: "Gone Away",
      url: "https://gone.example/a",
    };
    const [kept] = value(readSaved({ v: 1, stories: [raw] }));
    expect(kept).toMatchObject({ source: "gone-away", sourceName: "Gone Away" });
    expect(whenText(kept, NOW)).toBe("just now");
  });

  it.each([
    "http://gone.example/a",
    "https://localhost/a",
    "https://127.0.0.1/a",
    "https://0x7f.1/a",
    "https://2130706433/a",
    "https://[::1]/a",
    "https://gone.example:8443/a",
    "https://gone.example./a",
  ])("are dropped with the address %s", (url) => {
    expect(value(readSaved({ v: 1, stories: [saved({ url }), saved()] }))).toEqual([saved()]);
  });

  it.each<Record<string, unknown>>([
    { source: "" },
    { source: "a|b" },
    { source: 7 },
    { sourceName: "" },
  ])("are dropped with %j", (wrong) => {
    expect(value(readSaved({ v: 1, stories: [{ ...saved(), ...wrong }] }))).toEqual([]);
  });

  it("aren't lost for a value nothing depends on", () => {
    const raw = { ...saved(), savedAt: undefined };
    expect(value(readSaved({ v: 1, stories: [raw] }))).toEqual([saved({ savedAt: NOW })]);
  });

  it("are all read when more are stored than can be saved now, so none is lost at the next save", () => {
    const list = Array.from({ length: SAVED_MOST + 1 }, (_, i) =>
      saved({ url: `https://www.eff.org/${i}` }),
    );
    expect(value(readSaved(stored(writeSaved(list))))).toHaveLength(SAVED_MOST + 1);
  });
});

describe("briefings", () => {
  const readDay = (day: unknown) => value(readBriefings({ v: 1, day, week: null })).day;

  it("come back as they were written", () => {
    const week = briefing({ cutShort: true, model: "" });
    const all = { day: briefing(), week, tried: { day: NOW, week: NOW - 1 }, asked: null };
    expect(value(readBriefings(stored(writeBriefings(all))))).toEqual(all);
    expect(value(readBriefings({ v: 1 }))).toEqual(NO_BRIEFINGS);
  });

  it("say which one the model was asked for, only when every story of it can be read", () => {
    const stories = briefing().points[0].refs;
    const asked = { span: "day" as const, at: NOW, stories };
    const all = { ...NO_BRIEFINGS, asked };
    expect(value(readBriefings(stored(writeBriefings(all))))).toEqual(all);
    for (const wrong of [
      null,
      { ...asked, span: "month" },
      { ...asked, at: "now" },
      { ...asked, stories: "eff" },
      { ...asked, stories: [...stories, { ...stories[0], url: "https://example.org/a" }] },
    ]) {
      expect(value(readBriefings({ v: 1, asked: wrong }))).toEqual(NO_BRIEFINGS);
    }
  });

  it("have not been tried when what says so is nonsense", () => {
    for (const tried of [null, "today", [NOW], { day: "today", week: 9e15 }]) {
      expect(value(readBriefings({ v: 1, tried }))).toEqual(NO_BRIEFINGS);
    }
  });

  it("lose a point that names no story the page could open", () => {
    const [good] = briefing().points;
    const [ref] = good.refs;
    const points = [
      { ...good, refs: [] },
      { ...good, refs: "eff" },
      { ...good, refs: [{ ...ref, url: "https://example.org/a" }] },
      { ...good, refs: [{ ...ref, source: "gone" }] },
      { ...good, topic: "sport" },
      { ...good, text: "" },
      null,
      { ...good, refs: [null, ref] },
    ];
    expect(readDay({ ...briefing(), points })?.points).toEqual([good]);
    expect(readDay({ ...briefing(), points: points.slice(0, 7) })).toBeNull();
  });

  it.each([{ writtenAt: "today" }, { model: 7 }, { read: 1.5 }, { cutShort: 0 }, { points: null }])(
    "are nothing with %j",
    (wrong) => {
      expect(readDay({ ...briefing(), ...wrong })).toBeNull();
    },
  );
});
