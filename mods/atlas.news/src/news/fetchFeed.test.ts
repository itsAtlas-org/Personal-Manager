// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One reading of a feed, over the real bridge to a fake PM: what is asked of the publisher, what each
// kind of answer becomes, and when it may be asked again. The feeds are invented.

import { afterEach, describe, expect, it } from "vitest";
import { RETRY_LEAST, RETRY_MOST, fetchFeed, waitText, type FeedReading } from "./fetchFeed";
import { sourceOf } from "./sources";
import { NO_CACHE, type FeedCache } from "./stored";
import { DAY, HOUR, MINUTE, type SourceId, type Story } from "./types";
import { connectPm } from "../lib/pm";
import { memoryPm, page, refuse, rss, type Answer } from "../testing";

afterEach(() => connectPm(null));

const NOW = Date.UTC(2026, 11, 24, 12);
const voices = sourceOf("global-voices");
const URL_A = "https://globalvoices.org/a/";
const URL_B = "https://globalvoices.org/b/";

function story(source: SourceId, url: string, more: Partial<Story> = {}): Story {
  return {
    id: `${source}|${url}`,
    source,
    title: "A bridge opens",
    url,
    excerpt: "",
    author: "",
    time: NOW - HOUR,
    timeKind: "published",
    ...more,
  };
}

const kept = (stories: Story[], more: Partial<FeedCache> = {}): FeedCache => ({
  etag: '"one"',
  lastModified: "Thu, 24 Dec 2026 10:00:00 GMT",
  checkedAt: NOW - 2 * HOUR,
  waitUntil: null,
  failedAt: null,
  stories,
  ...more,
});

/** Read `source` once, with PM answering the fetch with `answer`. */
async function reading(answer: Answer, have = NO_CACHE, source = voices) {
  const pm = await memoryPm({ answers: { "net.fetch": answer } });
  const got = await fetchFeed(source, have, NOW);
  const { url, headers } = pm.of("net.fetch")[0].args as {
    url: string;
    headers: Record<string, string>;
  };
  return { got, url, headers };
}

const cacheOf = (got: FeedReading): FeedCache => {
  if (got.kind !== "ok") throw new Error(got.kind);
  return got.cache;
};

describe("what is asked", () => {
  it("the feed whole the first time, and its marks are kept for the next", async () => {
    const body = rss([{ title: "A bridge opens", url: URL_A, at: NOW - HOUR }]);
    const { got, url, headers } = await reading(
      page(body, { etag: 'W/"x"', "last-modified": "Thu, 24 Dec 2026 11:00:00 GMT" }),
    );
    expect(url).toBe(voices.feedUrl);
    expect(Object.keys(headers)).toEqual(["accept"]);
    expect(cacheOf(got)).toMatchObject({
      etag: 'W/"x"',
      lastModified: "Thu, 24 Dec 2026 11:00:00 GMT",
      checkedAt: NOW,
      stories: [{ title: "A bridge opens", time: NOW - HOUR }],
    });
  });

  it("only what is new after that, by the marks the publisher gave", async () => {
    const { headers } = await reading(
      { status: 304, headers: {}, bodyText: "" },
      kept([story("global-voices", URL_A)]),
    );
    expect(headers).toMatchObject({
      "if-none-match": '"one"',
      "if-modified-since": "Thu, 24 Dec 2026 10:00:00 GMT",
    });
  });

  it("the feed whole when no story is kept, since 'nothing new' would leave none", async () => {
    const { headers } = await reading(page(rss([])), kept([]));
    expect(Object.keys(headers)).toEqual(["accept"]);
  });
});

describe("a feed with nothing new", () => {
  const unchanged = { status: 304, headers: {}, bodyText: "" };

  it("keeps the stories and the marks, and counts as read now", async () => {
    // The wait it once asked for is over, or it would not have been read.
    const over = { waitUntil: NOW - MINUTE, failedAt: NOW - HOUR };
    const have = kept([story("global-voices", URL_A)], over);
    const { got } = await reading(unchanged, have);
    expect(cacheOf(got)).toEqual({ ...have, checkedAt: NOW, waitUntil: null, failedAt: null });
  });

  it("lets go of a dated story that is too old, but not of an undated one the feed still lists", async () => {
    const pib = sourceOf("pib");
    const dated = story("pib", "https://www.pib.gov.in/1", { time: NOW - 9 * DAY });
    const undated = story("pib", "https://www.pib.gov.in/2", {
      time: NOW - 9 * DAY,
      timeKind: "seen",
    });
    const { got } = await reading(unchanged, kept([dated, undated]), pib);
    // Dropped, it would come back as a new story the next time the feed changed.
    expect(cacheOf(got).stories).toEqual([undated]);
  });

  it("is an error from a publisher that was asked for the whole feed", async () => {
    const { got } = await reading(unchanged);
    expect(got).toMatchObject({
      kind: "failed",
      text: "Global Voices answered with an error (304).",
    });
  });
});

it("a new reading joins the stories kept, and its marks replace the old ones", async () => {
  const body = rss([{ title: "A ferry returns", url: URL_B, at: NOW - MINUTE }]);
  const { got } = await reading(page(body), kept([story("global-voices", URL_A)]));
  const cache = cacheOf(got);
  expect(cache.stories.map((s) => s.url)).toEqual([URL_B, URL_A]);
  // The publisher gave none this time, so the old ones say nothing about this feed.
  expect(cache).toMatchObject({ etag: "", lastModified: "" });
});

describe("a publisher that is busy", () => {
  const busy = (after: string, status = 429) => ({
    status,
    headers: { "retry-after": after },
    bodyText: "",
  });
  const inAnHour = new Date(NOW + HOUR).toUTCString();

  it.each([
    ["seconds", busy("7200"), NOW + 2 * HOUR],
    ["a date", busy(inAnHour, 503), NOW + HOUR],
    ["less than the least", busy("5"), NOW + RETRY_LEAST],
    ["a date gone by", busy("Thu, 24 Dec 2020 10:00:00 GMT"), NOW + RETRY_LEAST],
    ["longer than the most", busy("999999999"), NOW + RETRY_MOST],
    // Too many requests is a request to wait in itself.
    ["no time at all", { status: 429, headers: {}, bodyText: "" }, NOW + RETRY_LEAST],
    ["nothing that can be read", busy("soon"), NOW + RETRY_LEAST],
  ])("is given the time it asks for: %s", async (_name, answer, until) => {
    const { got } = await reading(answer);
    expect(got).toEqual({ kind: "wait", until });
  });

  it("the sentence says when, with the date when that isn't today", () => {
    expect(waitText(voices, NOW + 30 * MINUTE, NOW)).toMatch(
      /^Global Voices asked News to wait\. It can be read again after \d[^-]*\.$/,
    );
    expect(waitText(voices, NOW + DAY, NOW)).toMatch(/ on \d\d-\d\d(-\d{4})?\.$/);
  });

  it("is an error like any other when it is down and doesn't say for how long", async () => {
    for (const answer of [busy("soon", 503), { status: 503, headers: {}, bodyText: "" }]) {
      const { got } = await reading(answer);
      expect(got).toEqual({
        kind: "failed",
        text: "Global Voices answered with an error (503).",
        answered: true,
      });
    }
  });
});

describe("what goes wrong is one sentence, and whether the site had a part in it", () => {
  it.each([
    [
      "an error",
      { status: 500, headers: {}, bodyText: rss([]) },
      "GOV.UK answered with an error (500).",
      true,
    ],
    [
      "a web page",
      page("<!doctype html><p>Hello</p>"),
      "GOV.UK sent something News can't read.",
      true,
    ],
    ["nothing", page(""), "GOV.UK sent something News can't read.", true],
    [
      "PM's refusal",
      refuse("MOD-6004", "PM couldn't reach that website in time."),
      "PM couldn't reach that website in time.",
      false,
    ],
    [
      "no answer PM would give",
      { odd: true },
      "PM's answer to net.fetch wasn't what News expected.",
      false,
    ],
  ])("%s", async (_name, answer, text, answered) => {
    const { got } = await reading(answer, NO_CACHE, sourceOf("gov-uk"));
    expect(got).toEqual({ kind: "failed", text, answered });
  });
});
