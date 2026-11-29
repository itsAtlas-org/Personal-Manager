// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Two device-local choices behind P1's ticks (spec 7.2, "Which account new people go to"): whether
// the Add person dialog starts with "In Google Contacts" ticked, and which account was used last.
// Neither is a synced setting: a second computer asks again. The tick holds no address, so like the
// People sort it lives in localStorage (a blocked or empty store just means the defaults). The
// account IS an email address, so it lives in the encrypted store under `contacts_ui` (see
// storedPrefs.ts), the way the calendar's last-used calendar does; SECURITY.md promises that nothing
// naming a cloud account sits in the webview's plaintext localStorage.

import { readStored, writeStored } from "./storedPrefs";

const ADD_KEY = "pm.contacts.addToGoogle";
const PREF_KEY = "contacts_ui";

/** The Add dialog's tick: on the first time, then whatever it was left at. */
export function readAddToGoogle(): boolean {
  try {
    return localStorage.getItem(ADD_KEY) !== "no";
  } catch {
    return true;
  }
}

export function writeAddToGoogle(on: boolean): void {
  try {
    localStorage.setItem(ADD_KEY, on ? "yes" : "no");
  } catch {
    // Best-effort: the choice just isn't remembered on this device.
  }
}

export function readLastAccount(): string | null {
  const last = readStored(PREF_KEY).lastAccount;
  return typeof last === "string" && last !== "" ? last : null;
}

export function writeLastAccount(account: string): void {
  writeStored(PREF_KEY, { lastAccount: account });
}

/** The account a new person goes to: the last one used while it is still sending, else the first. */
export function chooseAccount(sending: readonly string[], last: string | null): string | null {
  if (last !== null && sending.includes(last)) return last;
  return sending[0] ?? null;
}
