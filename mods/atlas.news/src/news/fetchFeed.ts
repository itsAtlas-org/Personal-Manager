// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One reading of one publisher's feed. It asks politely: with the marks of the last reading (ETag and
// Last-Modified), so a feed with nothing new costs the publisher an empty answer, and it notes how
// long a busy publisher asks to be left alone (Retry-After). Whatever goes wrong comes back as one
// sentence that names the source, because the page shows it beside that source while the others carry
// on. It never throws.

import { formatClock, formatDateLocal } from "../../../../src/kit/lib/format";
import { isNotAllowed } from "../lib/permissions";
import { PmError, fetchText } from "../lib/pm";
import { parseFeed } from "./feeds";
import { mergeStories } from "./library";
import type { FeedCache } from "./stored";
import { HOUR, MINUTE, type FeedStory, type Source, type Story } from "./types";
import { say } from "../../../../src/kit/lib/words";

const ACCEPT =
  "application/atom+xml, application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1";

/** The shortest wait after a failure. */
export const RETRY_LEAST = 15 * MINUTE;
/** The longest a publisher's Retry-After is taken at its word. */
export const RETRY_MOST = 24 * HOUR;

export type FeedReading =
  | { kind: "ok"; cache: FeedCache }
  /** `text`: why, as a sentence to show. `answered`: the site did answer, only not with its feed. */
  | { kind: "failed"; text: string; answered: boolean }
  /** The publisher asked not to be read again before `until` (epoch ms). */
  | { kind: "wait"; until: number }
  /** PM doesn't let News reach the internet. The site was not asked. */
  | { kind: "off" };

/** When a Retry-After header says to come back (seconds or a date), or null when it says nothing. */
function askedTime(header: string | undefined, now: number): number | null {
  const value = (header ?? "").trim();
  if (/^\d{1,9}$/.test(value)) return now + Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

/** A clock time a person can wait for: "14:30", with the date when it isn't today. */
function clock(at: number, now: number): string {
  const then = new Date(at);
  const time = formatClock(then);
  const today = then.toDateString() === new Date(now).toDateString();
  return today ? time : say("{time} on {then}", { time, then: formatDateLocal(then) });
}

/** What to say while a publisher's wait lasts. */
export const waitText = (source: Source, until: number, now: number): string =>
  say("{name} asked News to wait. It can be read again after {until}.", {
    name: source.name,
    until: clock(until, now),
  });

/** What to say when News is opened soon after a failure: it doesn't ask again by itself yet. */
export const failedText = (source: Source, until: number, now: number): string =>
  say("{name} couldn't be read. News tries again after {until}.", {
    name: source.name,
    until: clock(until, now),
  });

/** The feed has not changed, so it still lists the stories that carry no date of their own. They are
 *  handed to the merge as listed again: dropped by age now, they would come back as new the next time
 *  the feed changed. */
const stillListed = (stories: readonly Story[]): FeedStory[] =>
  stories
    .filter((s) => s.timeKind === "seen")
    .map((s) => ({ ...s, at: null, atKind: "published" }));

export async function fetchFeed(
  source: Source,
  have: FeedCache,
  now: number,
): Promise<FeedReading> {
  const failed = (text: string, answered = true): FeedReading => ({
    kind: "failed",
    text,
    answered,
  });
  const headers: Record<string, string> = { accept: ACCEPT };
  // With no stories kept, "nothing new" would leave the page with nothing: ask for the whole feed.
  const known = have.stories.length > 0 ? have : null;
  if (known?.etag) headers["if-none-match"] = known.etag;
  if (known?.lastModified) headers["if-modified-since"] = known.lastModified;
  try {
    const reply = await fetchText(source.feedUrl, headers);
    if (reply.status === 304 && known) {
      const stories = mergeStories(known.stories, stillListed(known.stories), now);
      return {
        kind: "ok",
        cache: { ...known, checkedAt: now, waitUntil: null, failedAt: null, stories },
      };
    }
    if (reply.status === 429 || reply.status === 503) {
      // "Too many requests" asks for a wait even when it doesn't say how long.
      const at =
        askedTime(reply.headers["retry-after"], now) ?? (reply.status === 429 ? now : null);
      if (at !== null) {
        const until = Math.min(Math.max(at, now + RETRY_LEAST), now + RETRY_MOST);
        return { kind: "wait", until };
      }
    }
    if (reply.status !== 200) {
      return failed(
        say("{name} answered with an error ({status}).", {
          name: source.name,
          status: reply.status,
        }),
      );
    }
    const got = parseFeed(source, reply.text, now);
    if (!got) return failed(say("{name} sent something News can't read.", { name: source.name }));
    return {
      kind: "ok",
      cache: {
        etag: reply.headers.etag ?? "",
        lastModified: reply.headers["last-modified"] ?? "",
        checkedAt: now,
        waitUntil: null,
        failedAt: null,
        stories: mergeStories(have.stories, got, now),
      },
    };
  } catch (error) {
    if (isNotAllowed(error)) return { kind: "off" };
    if (error instanceof PmError) return failed(error.message, false);
    return failed(say("{name} sent something News can't read.", { name: source.name }));
  }
}
