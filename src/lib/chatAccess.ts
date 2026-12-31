// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for what chats may see of PM (#1442), for the three places that show it: the card in a chat,
// the button by its message box and the Assistant page in Settings. PM keeps the answers and does the checking.

import type { ChatArea, ChatAreaState } from "./types";
import { say, sayCommas } from "../kit/lib/words";

export const CHAT_AREAS: Record<ChatArea, { label: string; yours: string; holds: string }> = {
  calendar: {
    label: say("Calendar"),
    yours: say("your calendar"),
    holds: say("Your events, with their places and guests."),
  },
  work: {
    label: say("Tasks and projects"),
    yours: say("your tasks and projects"),
    holds: say("Milestones too, and what PM flags as due or late."),
  },
  files: {
    label: say("Files and past chats"),
    yours: say("your files and past chats"),
    holds: say("The parts that fit your question."),
  },
  people: {
    label: say("Contacts"),
    yours: say("your contacts"),
    holds: say("Whoever your question is about, with their details and your notes."),
  },
  notes: {
    label: say("Notes and mods"),
    yours: say("your notes and mods"),
    holds: say("Pinboard notes, and what other mods have saved."),
  },
  learned: {
    label: say("What PM learned about you"),
    yours: say("what PM learned about you"),
    holds: say("How you like your answers, and the like."),
  },
  mail: {
    label: say("Mail"),
    yours: say("your mail"),
    holds: say("The mails that fit your question, of the accounts you let the assistant read."),
  },
};

/** "your calendar", "your calendar and your contacts", "your calendar, your files and past chats and …". */
export function theseOfYours(areas: ChatArea[]): string {
  const all = areas.map((a) => CHAT_AREAS[a].yours);
  const last = all.pop() ?? "";
  return all.length ? say("{join} and {last}", { join: sayCommas(all), last }) : last;
}

/** What the button by the message box says of the chat. */
export function inShort(states: ChatAreaState[]): string {
  const on = states.filter((s) => s.allowed).length;
  if (on === 0) return say("none");
  return on === states.length ? say("all") : say("{on} of {n}", { on, n: states.length });
}

/** Said when the rule for every chat has changed, so that what shows a chat's own reads it again. */
export const CHAT_ACCESS_EVENT = "pm:chat-access-changed";
export const tellChatAccessChanged = () => window.dispatchEvent(new Event(CHAT_ACCESS_EVENT));
