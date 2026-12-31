// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: the first choice, then a header over one pane that scrolls. Which view and which topic is
// the page's own business and isn't kept, so News always opens on Today.

import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Callout } from "../../../../src/kit";
import { formatDateFull } from "../../../../src/kit/lib/format";
import { useNowTick } from "../../../../src/kit/lib/useNowTick";
import { INTERNET_OFF } from "../lib/permissions";
import { sourceOf, TOPICS } from "../news/sources";
import type { NewsStore, TopicId } from "../news/types";
import { Header } from "./Header";
import { SavedView } from "./SavedView";
import { SourcesView } from "./SourcesView";
import { SpanView } from "./SpanView";
import { useNews } from "./useNews";
import { Welcome } from "./Welcome";
import { VIEWS, type View } from "./words";
import { say } from "../../../../src/kit/lib/words";

export function NewsView({ store }: { store: NewsStore }) {
  const state = useNews(store);
  const now = useNowTick().getTime();
  const [view, setView] = useState<View>("day");
  const [picked, setPicked] = useState<TopicId | "all">("all");
  const pane = useRef<HTMLElement>(null);

  const { ready, settings, locked } = state;
  const followed = new Set(settings.sources.map((id) => sourceOf(id).topic));
  const topics = TOPICS.filter((t) => followed.has(t.id));
  // The picked topic's last source can be turned off after it was picked.
  const topic = topics.length > 1 && topics.some((t) => t.id === picked) ? picked : "all";
  // Choices that can't be read are not "no choice yet": a new first choice couldn't be kept.
  const welcome = ready && !settings.started && !locked.settings;

  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [view, topic]);

  // For a button in the pane that changes what the pane shows: when the button goes, the focus it had
  // moves to the pane and not to nowhere.
  const thenFocusPane = (act: () => void) => {
    flushSync(act);
    if (!pane.current?.contains(document.activeElement)) {
      pane.current?.focus({ preventScroll: true });
    }
  };

  const page = () => {
    if (!ready) return <p className="text-sm text-ink3">{say("Opening your news…")}</p>;
    if (welcome) {
      return <Welcome onBegin={(choice) => thenFocusPane(() => store.begin(choice))} />;
    }
    if (view === "saved") return <SavedView store={store} state={state} now={now} />;
    if (view === "sources") return <SourcesView store={store} state={state} now={now} />;
    return (
      <SpanView
        key={`${view}|${topic}`}
        store={store}
        state={state}
        span={view}
        topic={topic}
        // One topic has the page to itself, so it starts with more.
        first={topic === "all" && topics.length > 1 ? 5 : 12}
        now={now}
        onView={(next) => thenFocusPane(() => setView(next))}
        onRefresh={() => thenFocusPane(() => store.refresh())}
      />
    );
  };

  return (
    <>
      {ready && !welcome && (
        <Header
          store={store}
          state={state}
          now={now}
          view={view}
          onView={setView}
          topics={topics}
          topic={topic}
          onTopic={setPicked}
        />
      )}
      {/* The scrollbar's room is kept on a short page too, so the column never shifts sideways and
          stays in line with the header's. */}
      <main
        ref={pane}
        tabIndex={-1}
        aria-label={welcome ? say("Welcome") : VIEWS.find((v) => v.value === view)?.label}
        className="pm-page pm-scrollbars min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div className="pm-news-column mx-auto max-w-[46rem] px-4 pb-12 pt-5">
          {/* The newspaper's nameplate, which only Front Page draws (style.css). It is decoration: the
              page is already named by PM's bar above it. */}
          {ready && !welcome && (
            <div
              aria-hidden="true"
              data-date={formatDateFull(new Date(now).toISOString())}
              className="pm-masthead hidden"
            />
          )}
          {/* Said once, here, and not under each source. The saved stories don't need the internet. */}
          {state.internetOff && settings.sources.length > 0 && view !== "saved" && (
            <Callout tone="warning" size="md" live className="mb-8 break-words">
              {INTERNET_OFF}
            </Callout>
          )}
          {page()}
        </div>
      </main>
    </>
  );
}
