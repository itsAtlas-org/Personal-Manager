// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Two device-local choices behind P1's ticks (spec 7.2, "Which account new people go to"), kept
// apart for Google and iCloud: whether the Add person dialog starts with "In Google Contacts" (or
// "In iCloud Contacts") ticked, and which account was used last. Neither is a synced setting: a
// second computer asks again. The tick holds no address, so like the People sort it lives in
// localStorage (a blocked or empty store just means the defaults). The account IS an email address,
// so it lives in the encrypted store under `contacts_ui` (see storedPrefs.ts), the way the
// calendar's last-used calendar does; SECURITY.md promises that nothing naming a cloud account sits
// in the webview's plaintext localStorage.

import type { ContactProvider } from "./contactsProvider";
import { readStored, writeStored } from "./storedPrefs";

const ADD_KEYS = {
  google: "pm.contacts.addToGoogle",
  icloud: "pm.contacts.addToIcloud",
} as const;
const LAST_KEYS = { google: "lastAccount", icloud: "lastIcloudAccount" } as const;
const PREF_KEY = "contacts_ui";

/** The Add dialog's tick: on the first time, then whatever it was left at. */
export function readAddTo(provider: ContactProvider): boolean {
  try {
    return localStorage.getItem(ADD_KEYS[provider]) !== "no";
  } catch {
    return true;
  }
}

export function writeAddTo(provider: ContactProvider, on: boolean): void {
  try {
    localStorage.setItem(ADD_KEYS[provider], on ? "yes" : "no");
  } catch {
    // Best-effort: the choice just isn't remembered on this device.
  }
}

export function readLastAccount(provider: ContactProvider): string | null {
  const last = readStored(PREF_KEY)[LAST_KEYS[provider]];
  return typeof last === "string" && last !== "" ? last : null;
}

export function writeLastAccount(provider: ContactProvider, account: string): void {
  writeStored(PREF_KEY, { [LAST_KEYS[provider]]: account });
}

/** The account a new person goes to: the one picked in this dialog, else the last one used, each only
 *  while it is still sending (it can stop while the dialog is open); else the first. */
export function chooseAccount(
  sending: readonly string[],
  last: string | null,
  picked: string | null = null,
): string | null {
  const wanted = [picked, last].find((a) => a !== null && sending.includes(a));
  return wanted ?? sending[0] ?? null;
}
