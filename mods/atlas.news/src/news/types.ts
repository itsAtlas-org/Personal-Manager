// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words the News mod's parts use with each other. Only types and the few numbers more than one
// part needs: what a source is, what a story is once its feed has been read, what is kept, and what
// the page draws from. The feeds are strangers' text, so every `string` here that came from one has
// already been made plain (news/text.ts) and every address checked (news/feeds.ts).

/** What a person can follow. */
export type TopicId = "world" | "uk" | "india" | "tech" | "ai";

/** The sources there are. The catalogue is news/sources.ts. */
export type SourceId =
  "global-voices" | "gov-uk" | "pib" | "tldr-tech" | "eff" | "tldr-ai" | "arxiv-ai";

/** One publisher's feed, and the terms its text is shown under. */
export interface Source {
  readonly id: SourceId;
  /** The publisher as a reader knows it. */
  readonly name: string;
  readonly topic: TopicId;
  /** One plain sentence: what it is and who runs it. */
  readonly about: string;
  /** The feed, on the publisher's own site. Its host is one of the manifest's `internetHosts`. */
  readonly feedUrl: string;
  /** The exact hosts a story of this feed may link to. A story that links anywhere else is dropped. */
  readonly linkHosts: readonly string[];
  /** `story`: an article. `issue`: one newsletter issue holding several stories. `paper`: a paper's
   *  abstract. Only an article is matched with other outlets' articles. */
  readonly kind: "story" | "issue" | "paper";
  /** Titles and descriptions are plain text, not HTML (arXiv's `a < b` is not a tag). */
  readonly plainText: boolean;
  /** The feed's time is a day, not a moment: the page shows the date and no clock time. */
  readonly dateOnly: boolean;
  /** The most stories taken from one reading of the feed, in the feed's own order. */
  readonly takeMost: number;
  /** How long a reading stays fresh, in ms. The page never asks again sooner by itself. */
  readonly freshFor: number;
  /** Its licence lets a summary be written from its text, with credit. */
  readonly briefings: boolean;
  /** The credit the publisher asks for, shown wherever its stories are. */
  readonly credit: string;
  /** The publisher's own page of terms. */
  readonly terms: { readonly label: string; readonly url: string };
}

/** A story as one reading of its feed gave it. */
export interface FeedStory {
  /** `<source id>|<url>`: the same story has the same id at every reading. */
  id: string;
  source: SourceId;
  /** Never empty. */
  title: string;
  /** https, on one of the source's `linkHosts`. */
  url: string;
  /** The publisher's own summary or the start of the article, as plain text; "" when it gave none. */
  excerpt: string;
  /** Who wrote it, "" when the feed doesn't say. */
  author: string;
  /** When the feed says it was published or updated (epoch ms), or null when it doesn't say. */
  at: number | null;
  /** What `at` means: Atom's `updated` is not the day a story came out. */
  atKind: "published" | "updated";
}

/** A story as the page keeps it: with a time it can always be sorted by. */
export interface Story extends Omit<FeedStory, "at" | "atKind"> {
  /** Epoch ms: the feed's own time, else when this page first saw it. */
  time: number;
  timeKind: "published" | "updated" | "seen";
}

/** A story the person saved. It names its source itself, so it outlives the catalogue's entry. */
export interface SavedStory extends Story {
  sourceName: string;
  /** Shown nowhere yet. It is kept because it can't be worked out later. */
  savedAt: number;
}

/** Outlets' articles about one thing: the newest one leads. `others` is usually empty. */
export interface StoryGroup {
  lead: Story;
  others: Story[];
}

/** What a view covers: the last 24 hours, or the last 7 days. */
export type Span = "day" | "week";

/** What the person chose. */
export interface Settings {
  /** The first choice was made. Until then the page fetches nothing. */
  started: boolean;
  /** The sources that are on, in catalogue order. */
  sources: SourceId[];
  /** AI briefings are wanted (off until turned on). */
  briefings: boolean;
  /** Write one by itself when News opens and none was written or tried today (this week). */
  autoBriefings: boolean;
}

/** A story a briefing's point came from, kept with the briefing so it reads the same later. */
export interface BriefingRef {
  source: SourceId;
  title: string;
  url: string;
}

/** One line of a briefing. It always names at least one story. */
export interface BriefingPoint {
  topic: TopicId;
  text: string;
  refs: BriefingRef[];
}

export interface Briefing {
  writtenAt: number;
  /** The model PM says wrote it, "" when it doesn't say. */
  model: string;
  /** How many stories the model was given. */
  read: number;
  /** The model ran out of room, so the end is missing. */
  cutShort: boolean;
  points: BriefingPoint[];
}

/** Where one source stands. */
export interface SourceState {
  loading: boolean;
  /** When its feed was last read (a "nothing new" answer counts), or null. */
  checkedAt: number | null;
  /** Why the last try failed, as a sentence to show, or null. */
  error: string | null;
}

/** Everything the page draws from. A new object whenever anything in it changed. */
export interface NewsState {
  /** Storage has been read. Until then the page says it is opening. */
  ready: boolean;
  settings: Settings;
  /** The stories of the sources that are on, newest first. */
  stories: readonly Story[];
  sources: Readonly<Record<SourceId, SourceState>>;
  /** Saved stories, the latest saved first. */
  saved: readonly SavedStory[];
  /** What is stored for the settings or the saved stories can't be read, so it is left as it is and
   *  nothing is written over it. */
  locked: { settings: boolean; saved: boolean };
  /** PM doesn't let News reach the internet, so no source can be read. It is the same for all of them,
   *  so it is no source's own `error`. */
  internetOff: boolean;
  briefings: Readonly<Record<Span, Briefing | null>>;
  /** The briefing being written now. */
  writing: Span | null;
  briefingError: { span: Span; text: string } | null;
  /** Something the person did wasn't kept, as a sentence to show, or null. */
  notice: string | null;
}

/** The page's one source of truth. Every method returns at once; what it did shows in the state. */
export interface NewsStore {
  get(): NewsState;
  subscribe(listener: () => void): () => void;
  /** Read what is stored, then read every feed that is due, and keep doing so while the page is open. */
  start(): Promise<void>;
  /** The first choice: these topics' sources are on, and the first reading starts. */
  begin(choice: { topics: readonly TopicId[]; briefings: boolean }): void;
  setSource(id: SourceId, on: boolean): void;
  setBriefings(on: boolean): void;
  setAutoBriefings(on: boolean): void;
  /** Read the feeds now, except those tried a moment ago. */
  refresh(): void;
  save(story: Story): void;
  unsave(id: string): void;
  writeBriefing(span: Span): void;
  dismissNotice(): void;
  /** Resolves when everything asked to be stored has been tried. Never rejects. */
  idle(): Promise<void>;
  /** Stop reading feeds (the page is going away). */
  stop(): void;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
