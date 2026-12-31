// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The briefing at the top of Today and This week. A model wrote it, so every point stands beside the
// stories it came from, and the panel says who wrote it, when, and that it can be wrong. The old one
// stays up while a new one is written, and when writing it failed.

import { useId, useState } from "react";
import { Button, Callout, cn } from "../../../../src/kit";
import { formatClock, formatDateFull } from "../../../../src/kit/lib/format";
import { BRIEFING_LEAST, briefingStories, inThisSpan } from "../news/briefing";
import { sourceOf, topicLabel } from "../news/sources";
import type { Briefing, NewsState, NewsStore, Span } from "../news/types";
import { OutLink, QUIET_LINK } from "./OutLink";
import { ANY_BRIEFING_SOURCE, BRIEFING_SOURCES, LAST } from "./words";
import { say, sayCount, sayAs } from "../../../../src/kit/lib/words";

const NAME: Readonly<Record<Span, string>> = {
  day: say("today's briefing"),
  week: say("this week's briefing"),
};
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function BriefingPanel({
  store,
  state,
  span,
  now,
}: {
  store: NewsStore;
  state: NewsState;
  span: Span;
  now: number;
}) {
  const id = useId();
  const [asked, setAsked] = useState(false);
  const briefing = state.briefings[span];
  // Yesterday's briefing is still worth reading, but it isn't today's.
  const current = inThisSpan(briefing?.writtenAt, span, now);
  const error = state.briefingError?.span === span ? state.briefingError.text : null;
  const writing = state.writing === span;
  const readable = briefingStories(state.stories, span, now).length;
  const enough = readable >= BRIEFING_LEAST;

  return (
    <section
      data-help="news-briefing"
      aria-labelledby={id}
      className="pm-brief space-y-3 rounded-[var(--radius)] border border-border2 bg-surface p-4"
    >
      <h2 id={id} className="pm-h2 font-head text-xl font-semibold text-ink">
        {briefing && !current ? say("The last briefing") : capital(NAME[span])}
      </h2>
      {briefing ? (
        <Written briefing={briefing} now={now} />
      ) : (
        <p className="text-sm leading-relaxed text-ink3">
          {say(
            "A few lines on what happened {span}, written by your Background model from {briefingsources}. Each line links to its stories.",
            { span: LAST[span], briefingsources: BRIEFING_SOURCES },
          )}
        </p>
      )}
      {error !== null && !writing && (
        <Callout as="p" className="break-words">
          {error}
        </Callout>
      )}
      {!enough && !writing && (
        <p id={`${id}-least`} className="text-sm leading-relaxed text-ink3">
          {state.settings.sources.some((id) => sourceOf(id).briefings) ? (
            <>
              {briefing
                ? readable === 0
                  ? sayCount(
                      readable,
                      "A new one needs at least {briefingleast} stories from {anybriefingsource} {span}. There is none now.",
                      "A new one needs at least {briefingleast} stories from {anybriefingsource} {span}. There are none now.",
                      {
                        briefingleast: BRIEFING_LEAST,
                        anybriefingsource: ANY_BRIEFING_SOURCE,
                        span: LAST[span],
                      },
                    )
                  : sayCount(
                      readable,
                      "A new one needs at least {briefingleast} stories from {anybriefingsource} {span}. There is {n} now.",
                      "A new one needs at least {briefingleast} stories from {anybriefingsource} {span}. There are {n} now.",
                      {
                        briefingleast: BRIEFING_LEAST,
                        anybriefingsource: ANY_BRIEFING_SOURCE,
                        span: LAST[span],
                      },
                    )
                : readable === 0
                  ? sayCount(
                      readable,
                      "A briefing needs at least {briefingleast} stories from {anybriefingsource} {span}. There is none now.",
                      "A briefing needs at least {briefingleast} stories from {anybriefingsource} {span}. There are none now.",
                      {
                        briefingleast: BRIEFING_LEAST,
                        anybriefingsource: ANY_BRIEFING_SOURCE,
                        span: LAST[span],
                      },
                    )
                  : sayCount(
                      readable,
                      "A briefing needs at least {briefingleast} stories from {anybriefingsource} {span}. There is {n} now.",
                      "A briefing needs at least {briefingleast} stories from {anybriefingsource} {span}. There are {n} now.",
                      {
                        briefingleast: BRIEFING_LEAST,
                        anybriefingsource: ANY_BRIEFING_SOURCE,
                        span: LAST[span],
                      },
                    )}
            </>
          ) : (
            <>
              {say(
                "A briefing is written from {anybriefingsource}, and none of them is on. Turn one on under Sources.",
                { anybriefingsource: ANY_BRIEFING_SOURCE },
              )}
            </>
          )}
        </p>
      )}
      <p role="status" className={cn("text-sm text-ink2", state.writing === null && "sr-only")}>
        {state.writing !== null
          ? say("Writing {writing}. It can take a minute, and goes on if you leave this tab.", {
              writing: NAME[state.writing],
            })
          : asked && current && error === null
            ? say("{capital} is ready.", { capital: capital(NAME[span]) })
            : ""}
      </p>
      {/* One button from the first press to the last, so the focus stays on it throughout. */}
      <Button
        variant={current ? "tertiary" : "secondary"}
        size={current ? "xs" : "md"}
        disabled={!enough && !writing}
        aria-disabled={state.writing !== null || undefined}
        aria-describedby={!enough && !writing ? `${id}-least` : undefined}
        className={cn("aria-disabled:cursor-not-allowed", current && "-ml-1.5")}
        onClick={() => {
          if (state.writing !== null) return;
          setAsked(true);
          store.writeBriefing(span);
        }}
      >
        {writing
          ? say("Writing…")
          : current
            ? say("Write again")
            : say("Write {span}", { span: NAME[span] })}
      </Button>
    </section>
  );
}

function Written({ briefing, now }: { briefing: Briefing; now: number }) {
  const { points, model, writtenAt, read, cutShort } = briefing;
  const at = new Date(writtenAt);
  const day =
    at.toDateString() === new Date(now).toDateString()
      ? ""
      : ` ${sayAs("a day", "on {date}", { date: formatDateFull(at.toISOString()) })}`;
  return (
    <>
      <ul className="space-y-3">
        {points.map((point, i) => (
          // A briefing is drawn whole and never reordered, so its place is what names a point.
          <li key={i} className="sm:flex sm:gap-3">
            <span className="block text-xs leading-relaxed text-ink3 sm:w-12 sm:shrink-0 sm:pt-0.5">
              {topicLabel(point.topic)}
            </span>
            <div className="min-w-0 flex-1 break-words">
              <p className="text-sm leading-relaxed text-ink">{point.text}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-ink3">
                {point.refs.map((ref, n) => {
                  const name = sourceOf(ref.source).name;
                  return (
                    <span key={n}>
                      {n > 0 && ", "}
                      <OutLink
                        href={ref.url}
                        label={say("{name}: {text}", { name, text: ref.title })}
                        title={ref.title}
                        className={QUIET_LINK}
                      >
                        {name}
                      </OutLink>
                    </span>
                  );
                })}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {cutShort && (
        <p className="text-xs leading-relaxed text-ink3">
          {say("The model ran out of room, so the end of this briefing is missing.")}
        </p>
      )}
      <p className="break-words text-xs leading-relaxed text-ink3">
        {say(
          "Written by AI{x}{day} at {at} from {read}. It can be wrong, so open the story before you rely on it.",
          {
            x: model !== "" && ` (${model})`,
            day,
            at: formatClock(at),
            read: sayCount(read, "{n} story", "{n} stories"),
          },
        )}
      </p>
    </>
  );
}
