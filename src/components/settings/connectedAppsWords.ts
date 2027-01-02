// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Connected apps section says and offers, apart from the component so the words and the
// defaults are one place a test and a reviewer can read (and the component file exports only a
// component, which Fast Refresh needs). Scope ids are API 1.0's permission ids; `calendar.details`
// is never offered, and an app changes something itself only with one of the two `.write` ticks, which start off.

import type { McpScope } from "../../lib/modsTypes";
import { say } from "../../kit/lib/words";

/** The longest an app's name may be (Rust's `NAME_MAX_CHARS`). */
export const NAME_MAX = 60;

interface Choice {
  id: McpScope;
  label: string;
  detail: string;
  /** Whether it starts ticked. */
  on: boolean;
}

/** What an app may read, in the order the form lists it. */
export const SCOPE_CHOICES: readonly Choice[] = [
  {
    id: "tasks.read",
    label: say("Tasks"),
    // Says what the task record really holds (its "why" note too), and that a task's project or linked
    // event is named only when those boxes are ticked.
    detail: say(
      "Your tasks: titles, notes, dates and status. A task's project or linked event is named only if you tick those too.",
    ),
    on: true,
  },
  {
    id: "projects.read",
    label: say("Projects and milestones"),
    detail: say("Project names and milestones, and which project a task belongs to."),
    on: true,
  },
  {
    id: "calendar.read",
    label: say("Calendar events (no attendees)"),
    // Says the two things a person wouldn't guess: an event marked private goes out like any other
    // (PM's own views show it too), and the location is whatever the organiser typed there, which
    // can be a meeting link. The join link itself is never sent (`calendar_calls::event_dto`). It also
    // says what is left out: quiet calendars (`calendar::agenda_query`) and declined events
    // (`calendar_calls::agenda`); a calendar only hidden in the Calendar view is still shared.
    detail: say(
      "Event titles, times and locations, including events marked private. A location can hold a meeting link. Never who is invited. Quiet calendars and events you declined are left out.",
    ),
    on: true,
  },
  {
    // Starts OFF, with its own plain line: it sends text from the person's documents.
    id: "documents.text",
    label: say("Documents search"),
    detail: say("Sends text from your documents, also from the files in your connected accounts."),
    on: false,
  },
];

/** What an app may do besides reading, each with its own tick. All start off. */
export const DO_CHOICES: readonly Choice[] = [
  {
    id: "assistant.ask",
    label: say("Ask the assistant"),
    detail: say(
      "PM's assistant answers its questions from what you ticked above and nothing else. An answer can cost AI credit.",
    ),
    on: false,
  },
  {
    id: "assistant.suggest",
    label: say("Leave suggestions"),
    detail: say(
      "A new task, another day for one, or that something is finished. Each waits for your yes in Settings, under Assistant.",
    ),
    on: false,
  },
  {
    id: "tasks.write",
    label: say("Add and change tasks"),
    detail: say(
      "Right away, without asking you. Each change is listed in Settings, under Assistant, where you can undo it. It can't delete a task. To change one that is there, it needs Tasks above too.",
    ),
    on: false,
  },
  {
    id: "milestones.write",
    label: say("Add and change milestones"),
    detail: say(
      "The same for milestones: right away, listed, and yours to undo. It can't delete one. It needs Projects and milestones above.",
    ),
    on: false,
  },
];

/** PM's own report (INVARIANTS I-50), for an app that helps to fix PM. Both start off. */
export const REPORT_CHOICES: readonly Choice[] = [
  {
    id: "record.read",
    label: say("PM's report"),
    detail: say(
      "What failed in PM, what was slow, and what you did in PM if you have that recorded. Not your words or names.",
    ),
    on: false,
  },
  {
    id: "record.words",
    label: say("The words in it"),
    detail: say(
      "What errors said, and what you asked the assistant if you have that recorded. They can name your files, people and events.",
    ),
    on: false,
  },
];

const ALL_CHOICES = [...SCOPE_CHOICES, ...DO_CHOICES, ...REPORT_CHOICES];

/** The scopes ticked when the form opens. */
export const DEFAULT_SCOPES: readonly McpScope[] = ALL_CHOICES.filter((s) => s.on).map((s) => s.id);

/** What the documents tick sends. The list says it too: an app may have had the tick since before PM
 *  read the files in connected accounts for a search. */
export const DOCUMENTS_DETAIL = SCOPE_CHOICES.find((s) => s.id === "documents.text")!.detail;

/** A scope's name as the list shows it. */
export const SCOPE_LABEL: Record<string, string> = Object.fromEntries(
  ALL_CHOICES.map((s) => [s.id, s.label]),
);

export const NEEDS_PROJECTS = say("To change milestones, tick Projects and milestones too.");
export const NEEDS_REPORT = say("The words are part of PM's report, so tick that too.");

export const WARN_PROVIDER = say(
  "The AI provider of any app you connect is outside PM's zero-data-retention promise: what PM returns to it leaves PM.",
);
export const WARN_CONFIG = say(
  "Any program running as you can read a connected app's saved configuration and use its token.",
);
export const NOTE_UNTRUSTED = say(
  "What PM returns is text from your own data; treat it as untrusted by the app.",
);

export const COPY_FAILED = say("PM couldn't copy it. Select the text above and copy it yourself.");
