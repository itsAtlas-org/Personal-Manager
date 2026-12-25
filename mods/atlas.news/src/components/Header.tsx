// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The header: the views, when the feeds were last read with Refresh beside it, and the topics when
// there is more than one to choose from.

import { useState } from "react";
import { Button, cn, SegmentedControl, VisuallyHidden } from "../../../../src/kit";
import type { NewsState, NewsStore, TopicId } from "../news/types";
import { checkedText } from "../news/when";
import { count, VIEWS, type View } from "./words";

export function Header({
  store,
  state,
  now,
  view,
  onView,
  topics,
  topic,
  onTopic,
}: {
  store: NewsStore;
  state: NewsState;
  now: number;
  view: View;
  onView: (view: View) => void;
  topics: readonly { id: TopicId; label: string }[];
  topic: TopicId | "all";
  onTopic: (topic: TopicId | "all") => void;
}) {
  const [asked, setAsked] = useState(false);
  const on = state.settings.sources.map((id) => state.sources[id]);
  const loading = on.filter((s) => s.loading).length;
  const last = Math.max(0, ...on.map((s) => s.checkedAt ?? 0));
  const never = on.some((s) => s.error !== null) ? "Couldn't check" : checkedText(null, now);
  const checking = `Checking ${count(loading, "source", "sources")}…`;
  return (
    // The 12px is the width of the scrollbar in the pane below (style.css).
    <header data-help="news-views" className="shrink-0 border-b border-rule pr-[12px]">
      <div className="mx-auto max-w-[46rem] space-y-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <SegmentedControl
            ariaLabel="View"
            options={VIEWS}
            value={view}
            onChange={onView}
            className="flex-wrap"
          />
          {on.length > 0 && (
            <div
              data-help="news-refresh"
              className="flex grow items-center justify-between gap-3 sm:grow-0"
            >
              <span className="text-xs text-ink3">
                {loading > 0 ? checking : last > 0 ? checkedText(last, now) : never}
              </span>
              <Button
                size="bar"
                onClick={() => {
                  setAsked(true);
                  store.refresh();
                }}
              >
                Refresh
              </Button>
              {/* Only what Refresh did is read out. The line above changes every minute. */}
              <VisuallyHidden role="status">
                {asked && (loading > 0 ? checking : "Finished checking.")}
              </VisuallyHidden>
            </div>
          )}
        </div>
        {(view === "day" || view === "week") && topics.length > 1 && (
          <div role="group" aria-label="Topic" className="flex flex-wrap gap-0.5">
            {[{ id: "all" as const, label: "All" }, ...topics].map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === topic}
                onClick={() => onTopic(id)}
                className={cn(
                  "min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs transition",
                  id === topic
                    ? "border-ink4 bg-surface font-medium text-ink"
                    : "border-transparent text-ink3 hover:text-ink",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}
