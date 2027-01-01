// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Meetings page keeps when it is left: its switches as they were last set, whether they are folded
// away, the name typed for the next recording, and the meeting that was open.
//
// The page is unmounted with its tab, so nothing of this can live in it. The switches are about this computer,
// its microphone and its loudspeakers, so they are kept here and not in the vault. The name and the open
// meeting only last until PM closes.

const CHOICES_KEY = "pm.meetings.choices";
const FOLD_KEY = "pm.meetings.choicesOpen";

/** What a recording is to have. */
export interface MeetingChoices {
  /** What this computer plays, as well as the microphone. */
  computer: boolean;
  headphones: boolean;
  /** Who said what. */
  speakers: boolean;
  summary: boolean;
  keepSound: boolean;
}

/** Until the user has chosen. PM can't tell whether somebody wears headphones, and with loudspeakers a wrong
 *  yes writes the others down twice. */
const FIRST: MeetingChoices = {
  computer: true,
  headphones: false,
  speakers: true,
  summary: false,
  keepSound: false,
};

export function readMeetingChoices(): MeetingChoices {
  const choices = { ...FIRST };
  try {
    const kept = JSON.parse(localStorage.getItem(CHOICES_KEY) ?? "{}") as Record<string, unknown>;
    for (const name of Object.keys(FIRST) as (keyof MeetingChoices)[]) {
      const on = kept[name];
      if (typeof on === "boolean") choices[name] = on;
    }
  } catch {
    /* as they were at first */
  }
  return choices;
}

export function writeMeetingChoices(choices: MeetingChoices): void {
  try {
    localStorage.setItem(CHOICES_KEY, JSON.stringify(choices));
  } catch {
    /* they last until the tab is left */
  }
}

/** Null until the user has opened or folded them. */
export function readChoicesOpen(): boolean | null {
  try {
    const kept = localStorage.getItem(FOLD_KEY);
    return kept === "true" ? true : kept === "false" ? false : null;
  } catch {
    return null;
  }
}

export function writeChoicesOpen(open: boolean): void {
  try {
    localStorage.setItem(FOLD_KEY, String(open));
  } catch {
    /* it lasts until the tab is left */
  }
}

/** Until PM closes. */
export const untilClosed: {
  name: string;
  /** The document of the meeting whose notes are open. */
  shown: number | null;
  /** A recording's notes are still to come, and are to be shown when they do. */
  awaited: boolean;
} = { name: "", shown: null, awaited: false };
