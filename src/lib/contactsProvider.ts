// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the contacts screens call each provider. A row carries the provider word (`google`, `icloud`),
// and every sentence that names whose address book it is takes its words from here, so an Apple link
// is never described as Google's.

/** The short word: "Google", "iCloud". An unknown word reads as Google, the first provider. */
export const providerName = (provider: string) => (provider === "icloud" ? "iCloud" : "Google");

/** The address book's name: "Google Contacts", "iCloud Contacts". */
export const contactsBookName = (provider: string) => `${providerName(provider)} Contacts`;

/** Who signs PM out, and who answers a sign-in: "Google" or "Apple". */
export const providerCompany = (provider: string) => (provider === "icloud" ? "Apple" : "Google");

/** Only Google has a sending switch: Apple is read only in PM. */
export const canSend = (provider: string) => provider === "google";
