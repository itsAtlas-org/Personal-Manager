// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Boxes that get no microphone, though they are plain text to the browser: ids, addresses and numbers that
// nobody says aloud, and above all the words typed to confirm that something is deleted, which must be
// typed by hand. A new one of these belongs on the list; a password box never gets one (field.ts).

import { expect, it } from "vitest";

const SOURCES = import.meta.glob("../../components/**/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const TYPED_TO_CONFIRM = [
  "DeleteProjectDialog",
  "MergeProjectDialog",
  "RemovePmData",
  "mods/UnsignedConsentDialog",
];
const NOBODY_SAYS_ALOUD = [
  "GoogleCredentialBlock",
  "GoogleOwnProjectConnect",
  "MicrosoftCredentialBlock",
  "IcsFeedSubscription",
  "ShareVaultWizard",
  "assistant/DailyPlan",
  "calendar/edit/LinkPanel",
  "calendar/edit/ReminderList",
  "dev/WorkLogPanel",
  "localai/LocalAiEndpoint",
  "mods/ModAiLimit",
  "mods/ModPermissionPrompt",
  "onboarding/OnboardingLocalConnect",
  "onboarding/SignInGuide",
  "people/DetailRow",
  "people/PartialDateFields",
  "people/PhoneField",
  "settings/DailyLimitControl",
  "settings/LookSettings",
];

it.each([...TYPED_TO_CONFIRM, ...NOBODY_SAYS_ALOUD])(
  "%s has a box without a microphone",
  (name) => {
    expect(SOURCES[`../../components/${name}.tsx`]).toMatch(/<[Ii]nput[^>]*data-dictation="off"/);
  },
);
