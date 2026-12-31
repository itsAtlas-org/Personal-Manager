// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the assistant reads, by the names the backend gives each part (`assistant/bundle.rs`, `Kind`):
// its picture and what the tab calls it. The model's own headings say "the user" where this says "you".

import { say } from "../../kit/lib/words";

interface Source {
  label: string;
  /** Path data in the house idiom: 24 by 24, a stroke and no fill. */
  d: string;
}

export const SOURCES: Record<string, Source> = {
  flags: { label: say("Needs attention"), d: "M6 21V4M6 5h11l-2.5 4L17 13H6" },
  calendar: { label: say("Calendar"), d: "M4 6h16v14H4zM4 10.5h16M8.5 3.5V8M15.5 3.5V8" },
  tasks: { label: say("Tasks"), d: "M4.5 4.5h15v15h-15zM8 12.3l2.8 2.7L16 9.5" },
  milestones: { label: say("Milestones"), d: "M12 3l9 9-9 9-9-9z" },
  projects: {
    label: say("Projects"),
    d: "M3 18.5V5.5A1.5 1.5 0 0 1 4.5 4h4.7l2.3 2.75h8A1.5 1.5 0 0 1 21 8.25V18.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z",
  },
  chats: { label: say("Chat summaries"), d: "M4 5h16v11H11l-4.5 4v-4H4zM8 9h8M8 12h5" },
  documents: {
    label: say("Document summaries"),
    d: "M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6",
  },
  work: {
    label: say("Work in other AI apps"),
    d: "M4 5h16v11H4zM9 20h6M12 16v4M8 9l2 1.75L8 12.5M12.5 12.5H16",
  },
  people: {
    label: say("Contacts"),
    d: "M9 4.3a3.75 3.75 0 1 0 0 7.5 3.75 3.75 0 0 0 0-7.5zM2.5 20.5c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.7a3.75 3.75 0 0 1 0 6.6M18 15c2.2.8 3.5 2.8 3.5 5.5",
  },
  pinboard: { label: say("Pinboard notes"), d: "M9 3.5h6l-1 6 3.5 4h-11l3.5-4zM12 13.5V21" },
  mods: {
    label: say("Other mods"),
    d: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  },
  preferences: {
    label: say("How you like things"),
    d: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.75v4.5M9 14.75v4.5",
  },
};

/** The exact text's own picture, beside the parts it is made of. */
export const TEXT_ICON = "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5";

export function SourceIcon({ d }: { d: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}
