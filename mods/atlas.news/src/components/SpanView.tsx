// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Today and This week: the briefing, then a section for each topic. When there is nothing to show, the
// page says which nothing it is: no source is on, the feeds are still being read, none could be read,
// or it was a quiet day.

import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button, Callout, cn } from "../../../../src/kit";
import { arrange, type Section } from "../news/arrange";
import { groupStories } from "../news/groups";
import { withinSpan } from "../news/library";
import { sourceOf, topicLabel } from "../news/sources";
import type { NewsState, NewsStore, SourceId, Span, Story, TopicId } from "../news/types";
import { BriefingPanel } from "./BriefingPanel";
import { Credits } from "./Credits";
import { QUIET_LINK } from "./OutLink";
import { StoryRow } from "./StoryRow";
import { LAST, listOf, SETTINGS_LOCKED, type View } from "./words";

export function SpanView({
  store,
  state,
  span,
  topic,
  first,
  now,
  onView,
  onRefresh,
}: {
  store: NewsStore;
  state: NewsState;
  span: Span;
  topic: TopicId | "all";
  /** How many stories a section starts with. */
  first: number;
  now: number;
  onView: (view: View) => void;
  onRefresh: () => void;
}) {
  const { settings, stories, saved, locked, briefings } = state;
  const sections = useMemo(
    () => arrange(groupStories(withinSpan(stories, span, now)), topic),
    [stories, span, now, topic],
  );
  const savedIds = useMemo(() => new Set(saved.map((s) => s.id)), [saved]);
  // A briefing covers every topic, so it stands aside when the page is down to one.
  const briefed = settings.briefings && topic === "all";
  const briefing = briefed ? briefings[span] : null;
  const shown = useMemo(
    () =>
      new Set<SourceId>([
        ...sections.flatMap((section) =>
          section.groups.flatMap((g) => [g.lead.source, ...g.others.map((o) => o.source)]),
        ),
        // A briefing can outlast the stories it was written from.
        ...(briefing?.points ?? []).flatMap((point) => point.refs.map((ref) => ref.source)),
      ]),
    [sections, briefing],
  );
  const on = settings.sources.filter((id) => topic === "all" || sourceOf(id).topic === topic);
  const failed = on.filter((id) => state.sources[id].error !== null);

  // With the saved stories unreadable nothing can be saved: Saved says why.
  const saveButton = (story: Story) =>
    locked.saved ? null : <SaveButton story={story} saved={savedIds.has(story.id)} store={store} />;

  return (
    <div className="pm-span space-y-8">
      {briefed && (sections.length > 0 || briefing) && (
        <BriefingPanel store={store} state={state} span={span} now={now} />
      )}
      {sections.length === 0 ? (
        <Nothing
          state={state}
          on={on}
          span={span}
          topic={topic}
          onView={onView}
          onRefresh={onRefresh}
        />
      ) : (
        <>
          {failed.length > 0 && (
            <p className="break-words text-xs leading-relaxed text-ink3">
              News couldn't read {listOf(failed.map((id) => sourceOf(id).name))} the last time it
              tried.{" "}
              <button type="button" className={QUIET_LINK} onClick={() => onView("sources")}>
                See why in Sources
              </button>
            </p>
          )}
          {sections.map((section) => (
            <TopicSection
              key={section.topic}
              section={section}
              first={first}
              now={now}
              action={saveButton}
            />
          ))}
        </>
      )}
      <Credits shown={shown} excerpts={sections.length > 0} />
    </div>
  );
}

function TopicSection({
  section,
  first,
  now,
  action,
}: {
  section: Section;
  first: number;
  now: number;
  action: (story: Story) => ReactNode;
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  const revealed = useRef<HTMLAnchorElement>(null);
  const label = topicLabel(section.topic);
  const groups = all ? section.groups : section.groups.slice(0, first);
  const more = section.groups.length - groups.length;
  return (
    <section aria-labelledby={id} className="pm-news-section">
      <h2
        id={id}
        className="pm-h2 pm-news-heading border-b border-rule pb-2 font-head text-xl font-semibold text-ink"
      >
        <span>{label}</span>
      </h2>
      <ul className="pm-stories divide-y divide-rule">
        {groups.map(({ lead, others }, i) => (
          <StoryRow
            key={lead.id}
            story={lead}
            source={sourceOf(lead.source).name}
            others={others}
            now={now}
            headline={i === first ? revealed : undefined}
            action={action(lead)}
          />
        ))}
      </ul>
      {more > 0 && (
        <Button
          size="sm"
          aria-label={`Show ${more} more in ${label}`}
          onClick={() => {
            // The button is gone once the rest is there: reading goes on from the first of them.
            flushSync(() => setAll(true));
            revealed.current?.focus();
          }}
        >
          Show {more} more
        </Button>
      )}
    </section>
  );
}

function SaveButton({ story, saved, store }: { story: Story; saved: boolean; store: NewsStore }) {
  const word = saved ? "Saved" : "Save";
  return (
    <Button
      variant="tertiary"
      size="xs"
      aria-pressed={saved}
      aria-label={`${word}: ${story.title}`}
      className={cn("-mr-1.5", saved && "font-semibold")}
      onClick={() => (saved ? store.unsave(story.id) : store.save(story))}
    >
      {word}
    </Button>
  );
}

/** Why there is no story to show, and what can be done about it. */
function Nothing({
  state,
  on,
  span,
  topic,
  onView,
  onRefresh,
}: {
  state: NewsState;
  /** The sources that are on, of the topic that was picked. */
  on: readonly SourceId[];
  span: Span;
  topic: TopicId | "all";
  onView: (view: View) => void;
  onRefresh: () => void;
}) {
  const toSources = <Button onClick={() => onView("sources")}>Open Sources</Button>;

  if (on.length === 0) {
    if (state.locked.settings)
      return (
        <Callout tone="warning" size="md">
          {SETTINGS_LOCKED}
        </Callout>
      );
    return (
      <Empty title="No source is on." action={toSources}>
        Turn one on under Sources to see its stories here.
      </Empty>
    );
  }

  const { internetOff } = state;
  const errors = on.map((id) => state.sources[id].error).filter((e) => e !== null);
  const never = on.every((id) => state.sources[id].checkedAt === null);
  // The top of the page says why, and what to do about it.
  if (internetOff && never && errors.length < on.length) return null;

  // Not read yet and nothing wrong counts as being read: it is next in line.
  const waiting = on.filter((id) => {
    const { loading, checkedAt, error } = state.sources[id];
    return loading || (checkedAt === null && error === null && !internetOff);
  });
  const about = topic === "all" ? "" : ` on ${topicLabel(topic)}`;
  if (waiting.length > 0) {
    const names = listOf(waiting.map((id) => sourceOf(id).name));
    return never ? (
      <Empty title="Fetching your first stories…">Reading {names}.</Empty>
    ) : (
      <Empty title={`Nothing${about} ${LAST[span]} so far.`}>Still reading {names}.</Empty>
    );
  }

  if (errors.length === on.length) {
    return (
      <Empty
        title={
          on.length === 1
            ? `News couldn't read ${sourceOf(on[0]).name}.`
            : "News couldn't read any of your sources."
        }
        action={<Button onClick={onRefresh}>Refresh</Button>}
      >
        {[...new Set(errors)].map((error) => (
          <span key={error} className="block">
            {error}
          </span>
        ))}
      </Empty>
    );
  }

  const unread = on.filter((id) => state.sources[id].error !== null);
  const note =
    unread.length > 0 &&
    ` News couldn't read ${listOf(unread.map((id) => sourceOf(id).name))} the last time it tried.`;
  // With the internet off it may not have been a quiet day at all, only one News knows nothing about.
  const none = internetOff
    ? `News has nothing${about} from ${span === "day" ? "the last 24 hours" : "the last 7 days"}.`
    : `Nothing${about} ${LAST[span]}.`;
  return span === "day" ? (
    <Empty title={none} action={<Button onClick={() => onView("week")}>Show this week</Button>}>
      This week may have something.{note}
    </Empty>
  ) : (
    <Empty title={none} action={toSources}>
      Sources shows when each one was last read.{note}
    </Empty>
  );
}

/** A status throughout, so that a screen reader is told how the reading goes and how it ended. */
function Empty({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-3 py-6">
      <div role="status" className="space-y-1 break-words">
        <p className="font-head text-lg font-semibold text-ink">{title}</p>
        <p className="text-sm leading-relaxed text-ink3">{children}</p>
      </div>
      {action}
    </div>
  );
}
