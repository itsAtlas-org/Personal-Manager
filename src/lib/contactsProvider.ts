// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the contacts screens call each provider. A row carries the provider word (`google`, `icloud`,
// `microsoft`), and every sentence that names whose address book it is takes its words from here, so an
// Apple or Outlook link is never described as Google's.

import { say, sayList } from "../kit/lib/words";

/** The short word, and who signs PM out and answers a sign-in. */
const WORDS: Record<string, { name: string; company: string }> = {
  google: { name: "Google", company: "Google" },
  icloud: { name: "iCloud", company: "Apple" },
  microsoft: { name: "Outlook", company: "Microsoft" },
};
const wordsOf = (provider: string) => WORDS[provider] ?? WORDS.google;

/** The short word: "Google", "iCloud", "Outlook". An unknown word reads as Google, the first provider. */
export const providerName = (provider: string) => wordsOf(provider).name;

/** The address book's name: "Google Contacts", "iCloud Contacts", "Outlook Contacts". */
export const contactsBookName = (provider: string) =>
  say("{provider} Contacts", { provider: providerName(provider) });

/** Who signs PM out, and who answers a sign-in: "Google", "Apple" or "Microsoft". */
export const providerCompany = (provider: string) => wordsOf(provider).company;

/** The providers PM can send people to, in the order a screen offers them. */
export const CONTACT_PROVIDERS = ["google", "icloud"] as const;

export type ContactProvider = (typeof CONTACT_PROVIDERS)[number];

/** Every provider PM reads contacts from. */
export type LinkedProvider = ContactProvider | "microsoft";

/** Whether PM can change the contacts of this provider at all (Rust `contacts_accounts::can_send`). It
 *  only reads Outlook, so nothing about sending is offered there: no switch, no "add back". */
export const canSendTo = (provider: string) => provider !== "microsoft";

/** "Google", "iCloud" or "Google and iCloud", for a sentence about more than one. */
export const providerNames = (providers: readonly string[]) =>
  sayList([...new Set(providers)].map(providerName));
