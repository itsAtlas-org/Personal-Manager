// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The things PM can be asked to DO, as one typed list: the command palette is its first user, and an
// assistant or a voice mod may be others, so nothing of the palette is in here. An action never writes
// by itself. It asks its host for what the button for the same thing does, so that button's own
// questions, checks and dialogs stay.
//
// Only what has a button today is listed. Sync now has one per account and none for all of them, and
// there is no button that makes a new project. A backup is never started from here: its
// action opens Settings at Backup, where the person presses the page's own button.

import { createReasonFor, createTargets } from "./calendarEdit/createTargets";
import { isEditableProvider } from "./calendarEdit/serviceWords";
import { settingsPlace } from "./calendarEdit/settingsPlace";
import { appLockStatus, calendarOverview } from "./ipc";
import { appLanguage, say, sayAs } from "../kit/lib/words";

/** What a host can do, each the same thing as a button of PM's. A host leaves out what it has no
 *  way to do, and that action is then not available. */
export interface ActionHost {
  /** The task editor on a new task with this title. */
  addTask?: (title: string) => void;
  /** The Calendar's full editor on a new event with this title. */
  addEvent?: (title: string) => void;
  /** The People tab's Add a person, with this name. */
  addPerson?: (name: string) => void;
  newDocument?: () => void;
  newChat?: () => void;
  /** Settings at its Backup page. */
  openBackup?: () => void;
  showWhatsNew?: () => void;
  lock?: () => void;
}

/** What availability depends on, read by `loadActionState`. */
export interface ActionState {
  /** A new event can be made somewhere, as the Calendar's own button asks. */
  calendarWritable: boolean;
  /** Why none can, for the person. Null when one can, or when that isn't known. */
  noEventsBecause: string | null;
  /** The app lock is on and works here. */
  canLock: boolean;
}

export const NOTHING_KNOWN: ActionState = {
  calendarWritable: false,
  noEventsBecause: null,
  canLock: false,
};

export interface Action {
  id: string;
  /** As the person reads it. */
  name: string;
  /** Other ways it is asked for. Typing one (or the name), or two words into it, puts the action
   *  first. */
  words: readonly string[];
  /** Single words that find it from anywhere in what is typed, behind the named things. */
  keywords: readonly string[];
  /** Whether what is typed after its name goes into the form. */
  takesText: boolean;
  available: (state: ActionState, host: ActionHost) => boolean;
  /** Why it isn't available, where the person can do something about it. */
  why?: (state: ActionState) => string | null;
  run: (host: ActionHost, text: string) => void;
}

/** The ways of asking for a new `noun`. */
const asked = (noun: string, article = "a") =>
  ["add", "new", "create"].flatMap((verb) => [
    `${verb} ${noun}`,
    `${verb} ${article} ${noun}`,
    `${verb} a new ${noun}`,
    `${verb} new ${noun}`,
  ]);

/** The same in PM's language, from one text with a comma after each. The English ones always work too, and
 *  stand in the code as they are, so an English PM gets nothing from here. */
const ways = (list: string): string[] =>
  appLanguage() === "en" ? [] : list.split(/[,，、]\s*/).filter(Boolean);

export const ACTIONS: readonly Action[] = [
  {
    id: "add-task",
    name: say("Add a task"),
    words: [
      ...asked("task"),
      ...asked("todo"),
      ...ways(sayAs("ways of asking PM for it", "add task, new task, create task")),
    ],
    keywords: ["task", "todo", ...ways(sayAs("search words", "task, todo"))],
    takesText: true,
    available: (_, h) => !!h.addTask,
    run: (h, text) => h.addTask?.(text),
  },
  {
    id: "add-event",
    name: say("Add an event"),
    words: [
      ...asked("event", "an"),
      ...ways(sayAs("ways of asking PM for it", "add event, new event, create event")),
    ],
    keywords: ["event", ...ways(sayAs("search words", "event"))],
    takesText: true,
    available: (s, h) => !!h.addEvent && s.calendarWritable,
    why: (s) => s.noEventsBecause,
    run: (h, text) => h.addEvent?.(text),
  },
  {
    id: "add-person",
    name: say("Add a person"),
    words: [
      ...asked("person"),
      ...asked("contact"),
      ...ways(
        sayAs("ways of asking PM for it", "add person, new person, add contact, new contact"),
      ),
    ],
    keywords: ["person", "contact", ...ways(sayAs("search words", "person, contact"))],
    takesText: true,
    available: (_, h) => !!h.addPerson,
    run: (h, text) => h.addPerson?.(text),
  },
  {
    id: "new-document",
    name: say("New document"),
    words: [
      "new doc",
      "create document",
      "create a document",
      "create a new document",
      "write a document",
      "write a new document",
      "create note",
      "create a note",
      "text editor",
      ...ways(sayAs("ways of asking PM for it", "new document, create document, write a document")),
    ],
    keywords: [
      "document",
      "doc",
      "write",
      "note",
      "editor",
      ...ways(sayAs("search words", "document, write, note, editor")),
    ],
    // A new document is named when it is first saved.
    takesText: false,
    available: (_, h) => !!h.newDocument,
    run: (h) => h.newDocument?.(),
  },
  {
    id: "new-chat",
    name: say("New chat"),
    words: [
      "new conversation",
      "start a chat",
      "start a new chat",
      ...ways(sayAs("ways of asking PM for it", "new chat, start a chat")),
    ],
    keywords: ["chat", "conversation", ...ways(sayAs("search words", "chat, conversation"))],
    takesText: false,
    available: (_, h) => !!h.newChat,
    run: (h) => h.newChat?.(),
  },
  {
    id: "back-up",
    name: say("Back up…"),
    words: [
      "back up now",
      "back up",
      "backup now",
      "backup",
      ...ways(sayAs("ways of asking PM for it", "back up, back up now")),
    ],
    keywords: ["backup", ...ways(sayAs("search words", "backup"))],
    takesText: false,
    available: (_, h) => !!h.openBackup,
    run: (h) => h.openBackup?.(),
  },
  {
    id: "whats-new",
    name: say("What's new"),
    words: [
      "changelog",
      "release notes",
      ...ways(sayAs("ways of asking PM for it", "what's new, release notes")),
    ],
    keywords: ["what's", "changelog", ...ways(sayAs("search words", "new, news, changelog"))],
    takesText: false,
    available: (_, h) => !!h.showWhatsNew,
    run: (h) => h.showWhatsNew?.(),
  },
  {
    id: "lock",
    name: say("Lock PM"),
    words: ["lock", "lock now", ...ways(sayAs("ways of asking PM for it", "lock PM, lock now"))],
    keywords: ["lock", ...ways(sayAs("search words", "lock"))],
    takesText: false,
    available: (s, h) => !!h.lock && s.canLock,
    run: (h) => h.lock?.(),
  },
];

/** The most actions offered for one query. */
export const ACTIONS_MAX = 5;

/** A first word that asks for something by itself. Any other needs the second word begun, or a
 *  search for "back" or "text" would have an action on top of it. */
const OPENERS = [
  "add",
  "new",
  "create",
  ...ways(sayAs("first words that ask for something new", "add, new, create")),
];

/** Chinese has no spaces between words, so what is asked for may follow at once. */
const HAN = /\p{Script=Han}$/u;

/** The fewest letters of the last word typed that find a keyword they only begin. */
const KEYWORD_PREFIX_MIN = 3;

export interface ActionMatch {
  action: Action;
  /** What was typed after its name, exactly as typed; "" when there is none or it takes none. */
  text: string;
}

export interface ActionMatches {
  /** What was typed begins as these are asked for, so they belong before anything found. */
  leading: boolean;
  matches: ActionMatch[];
  /** What was typed asks for something that can't be done now, and this is why. */
  why?: string;
}

/** A word as it is compared: no capitals, accents, apostrophes or the chat's leading "@". */
function fold(word: string): string {
  return word
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u093c'’]/g, "")
    .replace(/^@+/, "")
    .toLowerCase();
}

/** How `typed` begins to ask for `action`: the text it would carry, or null when it doesn't. */
function beginning(
  action: Action,
  typed: readonly string[],
  restAfter: (words: number) => string,
): string | null {
  let partial = false;
  // The longest way of asking that was typed whole decides where the text starts.
  let used = 0;
  for (const phrase of [action.name, ...action.words]) {
    const words = phrase.split(" ").map(fold);
    if (typed.length >= words.length && words.every((w, i) => typed[i] === w)) {
      used = Math.max(used, words.length);
      continue;
    }
    if (words.length === 1 && HAN.test(phrase) && typed[0].startsWith(words[0])) {
      return action.takesText ? restAfter(0).slice(phrase.length).trimStart() : null;
    }
    if (typed.length > words.length) continue;
    // Part of the way there. The first word has to be whole: one letter is a search, not a request.
    const last = typed.length - 1;
    const sofar = typed.every((t, i) => (i < last ? t === words[i] : words[i].startsWith(t)));
    if (sofar && typed[0] === words[0] && (typed.length > 1 || OPENERS.includes(typed[0]))) {
      partial = true;
    }
    if (sofar && HAN.test(phrase) && OPENERS.some((o) => typed[0].startsWith(o))) partial = true;
  }
  if (used > 0 && (typed.length === used || action.takesText)) return restAfter(used);
  return partial ? "" : null;
}

/** The actions `query` asks for, among those available, at most `ACTIONS_MAX`. */
export function matchActions(query: string, state: ActionState, host: ActionHost): ActionMatches {
  const found = [...query.matchAll(/\S+/g)];
  const typed = found.map((m) => fold(m[0]));
  if (typed.length === 0) return { leading: false, matches: [] };
  const restAfter = (words: number) =>
    words < found.length ? query.slice(found[words].index).trimEnd() : "";
  const offered = ACTIONS.filter((a) => a.available(state, host));

  const leading = offered.flatMap((action) => {
    const text = beginning(action, typed, restAfter);
    return text === null ? [] : [{ action, text }];
  });
  if (leading.length > 0) return { leading: true, matches: leading.slice(0, ACTIONS_MAX) };

  const why = ACTIONS.filter((a) => !offered.includes(a) && beginning(a, typed, restAfter) !== null)
    .map((a) => a.why?.(state))
    .find((reason) => !!reason);
  const last = typed[typed.length - 1];
  const behind = offered
    .filter((a) =>
      a.keywords.map(fold).some(
        // A whole keyword anywhere, or the word being typed as far as it has got.
        (k) => typed.includes(k) || (last.length >= KEYWORD_PREFIX_MIN && k.startsWith(last)),
      ),
    )
    .map((action) => ({ action, text: "" }));
  return { leading: false, matches: behind.slice(0, ACTIONS_MAX), why: why ?? undefined };
}

/** What can be done now. A failed read says no, and nothing about why. */
export async function loadActionState(): Promise<ActionState> {
  const [events, canLock] = await Promise.all([eventState(), lockState()]);
  return { ...events, canLock };
}

async function lockState(): Promise<boolean> {
  try {
    const lock = await appLockStatus();
    return lock.enabled && lock.available;
  } catch {
    return false;
  }
}

/** As the Calendar decides whether its New event button can be used, and in its words for why not. With
 *  no account PM can edit the Calendar has no such button, so those words are only here. */
async function eventState(): Promise<Omit<ActionState, "canLock">> {
  try {
    const overview = await calendarOverview();
    const targets = createTargets(overview);
    if (targets.groups.length > 0) return { calendarWritable: true, noEventsBecause: null };
    const connected = overview.accounts.some((a) => isEditableProvider(a.provider));
    return {
      calendarWritable: false,
      noEventsBecause: connected
        ? createReasonFor(overview, targets)
        : say(
            "PM can only add events to a Google, Outlook or iCloud calendar. You can connect one in {settingsPlace}.",
            { settingsPlace: settingsPlace(say("Connectors")) },
          ),
    };
  } catch {
    return { calendarWritable: false, noEventsBecause: null };
  }
}
