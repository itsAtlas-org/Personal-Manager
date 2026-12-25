// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A stand-in for the news store, for tests of what the person sees: it starts from any state, notes
// what the page asked for, and changes only what the page needs to see change (the switches, the saved
// stories and that Refresh has begun). Its stories are invented. Ships nowhere: only tests import it.

import { SOURCES, sourceOf } from "../news/sources";
import {
  HOUR,
  type NewsState,
  type NewsStore,
  type SavedStory,
  type SourceId,
  type SourceState,
  type Story,
} from "../news/types";

export interface FakeStore extends NewsStore {
  /** What the page asked for, in order: the method's name, then what it was given. */
  asked: unknown[][];
  set(change: Partial<NewsState>): void;
}

/** A story of `source`, `hours` old. */
export function fakeStory(
  source: SourceId,
  title: string,
  hours = 1,
  more: Partial<Story> = {},
): Story {
  const url = `https://${sourceOf(source).linkHosts[0]}/${encodeURIComponent(title)}`;
  return {
    id: `${source}|${url}`,
    source,
    title,
    url,
    excerpt: "",
    author: "",
    time: Date.now() - hours * HOUR,
    timeKind: "published",
    ...more,
  };
}

/** Every source read `minutes` ago without trouble, but for the changes named. */
export function fakeSources(
  changes: Partial<Record<SourceId, Partial<SourceState>>> = {},
  checkedAt: number | null = Date.now() - 5 * 60_000,
): Record<SourceId, SourceState> {
  return Object.fromEntries(
    SOURCES.map((s) => [s.id, { loading: false, checkedAt, error: null, ...changes[s.id] }]),
  ) as Record<SourceId, SourceState>;
}

/** The person has started, with every source on, unless the change says otherwise. */
export function fakeStore(change: Partial<NewsState> = {}): FakeStore {
  let state: NewsState = {
    ready: true,
    settings: {
      started: true,
      sources: SOURCES.map((s) => s.id),
      briefings: false,
      autoBriefings: false,
    },
    stories: [],
    sources: fakeSources(),
    saved: [],
    locked: { settings: false, saved: false },
    internetOff: false,
    briefings: { day: null, week: null },
    writing: null,
    briefingError: null,
    notice: null,
    ...change,
  };
  const listeners = new Set<() => void>();
  const asked: unknown[][] = [];
  const set = (next: Partial<NewsState>) => {
    state = { ...state, ...next };
    listeners.forEach((l) => l());
  };
  const choose = (next: Partial<NewsState["settings"]>) =>
    set({ settings: { ...state.settings, ...next } });
  return {
    asked,
    set,
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: async () => void asked.push(["start"]),
    begin: (choice) => {
      asked.push(["begin", choice]);
      const sources = SOURCES.filter((s) => choice.topics.includes(s.topic)).map((s) => s.id);
      choose({ started: true, sources, briefings: choice.briefings });
    },
    setSource: (id, on) => {
      asked.push(["setSource", id, on]);
      const wanted = (s: SourceId) => (s === id ? on : state.settings.sources.includes(s));
      choose({ sources: SOURCES.map((s) => s.id).filter(wanted) });
    },
    setBriefings: (briefings) => {
      asked.push(["setBriefings", briefings]);
      choose({ briefings });
    },
    setAutoBriefings: (autoBriefings) => {
      asked.push(["setAutoBriefings", autoBriefings]);
      choose({ autoBriefings });
    },
    refresh: () => {
      asked.push(["refresh"]);
      const reading = state.settings.sources.map((id) => [
        id,
        { ...state.sources[id], loading: true },
      ]);
      set({ sources: { ...state.sources, ...Object.fromEntries(reading) } });
    },
    save: (story) => {
      asked.push(["save", story.id]);
      const { sourceName = sourceOf(story.source).name } = story as Partial<SavedStory>;
      set({ saved: [{ ...story, sourceName, savedAt: Date.now() }, ...state.saved] });
    },
    unsave: (id) => {
      asked.push(["unsave", id]);
      set({ saved: state.saved.filter((s) => s.id !== id) });
    },
    writeBriefing: (span) => void asked.push(["writeBriefing", span]),
    dismissNotice: () => {
      asked.push(["dismissNotice"]);
      set({ notice: null });
    },
    idle: async () => void asked.push(["idle"]),
    stop: () => void asked.push(["stop"]),
  };
}
