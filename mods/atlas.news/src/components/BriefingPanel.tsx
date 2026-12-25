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
import { ANY_BRIEFING_SOURCE, BRIEFING_SOURCES, count, LAST } from "./words";

const NAME: Readonly<Record<Span, string>> = {
  day: "today's briefing",
  week: "this week's briefing",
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
      className="space-y-3 rounded-[var(--radius)] border border-border2 bg-surface p-4"
    >
      <h2 id={id} className="font-head text-xl font-semibold text-ink">
        {briefing && !current ? "The last briefing" : capital(NAME[span])}
      </h2>
      {briefing ? (
        <Written briefing={briefing} now={now} />
      ) : (
        <p className="text-sm leading-relaxed text-ink3">
          A few lines on what happened {LAST[span]}, written by your Background model from{" "}
          {BRIEFING_SOURCES}. Each line links to its stories.
        </p>
      )}
      {error !== null && !writing && (
        // In ink: the red is too faint on the panel's own ground.
        <Callout as="p" body="ink" className="break-words">
          {error}
        </Callout>
      )}
      {!enough && !writing && (
        <p id={`${id}-least`} className="text-sm leading-relaxed text-ink3">
          {state.settings.sources.some((id) => sourceOf(id).briefings) ? (
            <>
              A {briefing ? "new one" : "briefing"} needs at least {BRIEFING_LEAST} stories from{" "}
              {ANY_BRIEFING_SOURCE} {LAST[span]}. There {readable === 1 ? "is" : "are"}{" "}
              {readable === 0 ? "none" : readable} now.
            </>
          ) : (
            <>
              A briefing is written from {ANY_BRIEFING_SOURCE}, and none of them is on. Turn one on
              under Sources.
            </>
          )}
        </p>
      )}
      <p role="status" className={cn("text-sm text-ink2", state.writing === null && "sr-only")}>
        {state.writing !== null
          ? `Writing ${NAME[state.writing]}. It can take a minute. Stay in News until it is ready, or the answer is lost.`
          : asked && current && error === null && `${capital(NAME[span])} is ready.`}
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
        {writing ? "Writing…" : current ? "Write again" : `Write ${NAME[span]}`}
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
      : ` on ${formatDateFull(at.toISOString())}`;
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
                        label={`${name}: ${ref.title}`}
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
          The model ran out of room, so the end of this briefing is missing.
        </p>
      )}
      <p className="break-words text-xs leading-relaxed text-ink3">
        Written by AI{model !== "" && ` (${model})`}
        {day} at {formatClock(at)} from {count(read, "story", "stories")}. It can be wrong, so open
        the story before you rely on it.
      </p>
    </>
  );
}
