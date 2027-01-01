// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { say } from "../../kit/lib/words";

/**
 * The parts of AI & Models that are about this computer: the anchor id, the heading word for word, and
 * the help entry the part's wrapper points at. On battery and Model memory are sections of the page in
 * their own right (`settings/registry.ts`, which names them the same); the others stand together inside
 * the page's "This computer", "Which model does what" and "Models on this computer".
 *
 * Copy that sends someone to one of them reads the name from here, so renaming one renames every
 * pointer to it instead of leaving a sentence naming a heading that no longer exists.
 */
export const LOCALAI_SECTIONS = [
  { id: "sec-localai-start", label: say("Your local model"), help: "settings-localai-start" },
  { id: "sec-localai-endpoint", label: say("Model server"), help: "settings-localai-endpoint" },
  { id: "sec-localai-machine", label: say("Your machine"), help: "settings-localai-machine" },
  {
    id: "sec-localai-roles",
    label: say("Local model for each job"),
    help: "settings-localai-roles",
  },
  { id: "sec-localai-power", label: say("On battery"), help: "settings-localai-power" },
  {
    id: "sec-localai-downloaded",
    label: say("Already on this device"),
    help: "settings-localai-downloaded",
  },
  { id: "sec-localai-models", label: say("All models"), help: "settings-localai-models" },
  { id: "sec-localai-lifecycle", label: say("Model memory"), help: "settings-localai-lifecycle" },
] as const;

export type SectionId = (typeof LOCALAI_SECTIONS)[number]["id"];

const LABELS = Object.fromEntries(LOCALAI_SECTIONS.map((s) => [s.id, s.label])) as Record<
  SectionId,
  string
>;

const HELPS = Object.fromEntries(LOCALAI_SECTIONS.map((s) => [s.id, s.help])) as Record<
  SectionId,
  string
>;

/** A section's name, exactly as the rail shows it — and as its own heading reads. */
export function sectionLabel(id: SectionId): string {
  return LABELS[id];
}

/** The help entry a section's wrapper points at (`data-help`), from the same row as its name. */
export function sectionHelp(id: SectionId): string {
  return HELPS[id];
}
