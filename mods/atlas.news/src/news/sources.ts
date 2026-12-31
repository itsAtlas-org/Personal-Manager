// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The catalogue: every source News can read, straight from its publisher, and the terms each one's
// text is shown under. The terms were read on the publishers' own pages on 24-12-2026; `credit` and
// `terms` are what those pages ask for. `briefings` is true only where the licence lets a summary be
// written from the text: PIB allows reproducing its releases accurately and says nothing of summaries,
// and TLDR's terms say nothing either way, so no AI model is ever given text from those two.
//
// A new source needs its feed's host in the manifest's `internetHosts` and a storage key of its own
// there (manifest.test.ts holds the three together), and its terms read first.

import { HOUR, type Source, type SourceId, type TopicId } from "./types";
import { say } from "../../../../src/kit/lib/words";

/** The topics, in the order the page shows them. */
export const TOPICS: readonly { readonly id: TopicId; readonly label: string }[] = [
  { id: "world", label: say("World") },
  { id: "uk", label: say("UK") },
  { id: "india", label: say("India") },
  { id: "tech", label: say("Tech") },
  { id: "ai", label: say("AI") },
];

export const SOURCES: readonly Source[] = [
  {
    id: "global-voices",
    name: say("Global Voices"),
    topic: "world",
    about: say("Reporting from writers and translators around the world."),
    feedUrl: "https://globalvoices.org/feed/",
    linkHosts: ["globalvoices.org"],
    kind: "story",
    plainText: false,
    dateOnly: false,
    takeMost: 40,
    freshFor: HOUR,
    briefings: true,
    credit: say(
      "By Global Voices and its authors, under CC BY 3.0 unless the story says otherwise.",
    ),
    terms: {
      label: say("Creative Commons Attribution 3.0"),
      url: "https://creativecommons.org/licenses/by/3.0/",
    },
  },
  {
    id: "gov-uk",
    name: "GOV.UK",
    topic: "uk",
    about: say("News and announcements from the UK government."),
    feedUrl: "https://www.gov.uk/search/news-and-communications.atom",
    linkHosts: ["www.gov.uk"],
    kind: "story",
    plainText: false,
    dateOnly: false,
    takeMost: 40,
    freshFor: HOUR,
    briefings: true,
    credit: say(
      "Contains public sector information licensed under the Open Government Licence v3.0.",
    ),
    terms: {
      label: say("Open Government Licence v3.0"),
      url: "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    },
  },
  {
    id: "pib",
    name: say("Press Information Bureau"),
    topic: "india",
    about: say("Press releases from the Government of India. Headlines only."),
    feedUrl: "https://www.pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3&reg=3",
    linkHosts: ["pib.gov.in", "www.pib.gov.in"],
    kind: "story",
    plainText: false,
    dateOnly: false,
    takeMost: 40,
    freshFor: HOUR,
    briefings: false,
    credit: say("Source: Press Information Bureau, Government of India."),
    terms: {
      label: say("PIB copyright policy"),
      url: "https://www.pib.gov.in/Content/102_2_Copyright-Policy.aspx",
    },
  },
  {
    id: "tldr-tech",
    name: say("TLDR Tech"),
    topic: "tech",
    about: say("A weekday newsletter. Each line is one issue, with its top stories."),
    feedUrl: "https://tldr.tech/api/rss/tech",
    linkHosts: ["tldr.tech"],
    kind: "issue",
    plainText: false,
    dateOnly: true,
    takeMost: 10,
    freshFor: 2 * HOUR,
    briefings: false,
    credit: say("Headlines from the TLDR newsletter."),
    terms: { label: say("TLDR terms"), url: "https://tldr.tech/terms" },
  },
  {
    id: "eff",
    name: "EFF",
    topic: "tech",
    about: say("Digital rights news from the Electronic Frontier Foundation."),
    feedUrl: "https://www.eff.org/rss/updates.xml",
    linkHosts: ["www.eff.org"],
    kind: "story",
    plainText: false,
    dateOnly: false,
    takeMost: 40,
    freshFor: 2 * HOUR,
    briefings: true,
    credit: say(
      "By the Electronic Frontier Foundation, under CC BY 4.0 unless the story says otherwise.",
    ),
    terms: {
      label: say("Creative Commons Attribution 4.0"),
      url: "https://creativecommons.org/licenses/by/4.0/",
    },
  },
  {
    id: "tldr-ai",
    name: say("TLDR AI"),
    topic: "ai",
    about: say("A weekday newsletter on AI. Each line is one issue, with its top stories."),
    feedUrl: "https://tldr.tech/api/rss/ai",
    linkHosts: ["tldr.tech"],
    kind: "issue",
    plainText: false,
    dateOnly: true,
    takeMost: 10,
    freshFor: 2 * HOUR,
    briefings: false,
    credit: say("Headlines from the TLDR AI newsletter."),
    terms: { label: say("TLDR terms"), url: "https://tldr.tech/terms" },
  },
  {
    id: "arxiv-ai",
    name: "arXiv",
    topic: "ai",
    about: say("New AI papers (cs.AI), up to 25 of each weekday's list."),
    feedUrl: "https://rss.arxiv.org/rss/cs.AI",
    linkHosts: ["arxiv.org"],
    kind: "paper",
    plainText: true,
    dateOnly: true,
    takeMost: 25,
    // arXiv publishes one list a day.
    freshFor: 6 * HOUR,
    briefings: true,
    credit: say("Thank you to arXiv for use of its open access interoperability."),
    terms: { label: say("arXiv API terms"), url: "https://info.arxiv.org/help/api/tou.html" },
  },
];

const BY_ID = new Map<string, Source>(SOURCES.map((s) => [s.id, s]));

/** The source with this id. */
export function sourceOf(id: SourceId): Source {
  const source = BY_ID.get(id);
  if (!source) throw new Error(`No source is called ${id}.`);
  return source;
}

export const isSourceId = (v: unknown): v is SourceId => typeof v === "string" && BY_ID.has(v);

export const sourcesOf = (topic: TopicId): Source[] => SOURCES.filter((s) => s.topic === topic);

export const topicLabel = (id: TopicId): string => TOPICS.find((t) => t.id === id)?.label ?? id;
