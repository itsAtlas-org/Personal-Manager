// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What setup goes through, by how much of it the person wants: its own questions, and between them
// screens made of Settings' sections, a question each. The controls are Settings' own (SettingsStep.tsx),
// so a setting is made once and never copied here. A new section of Settings needs a place on a screen, or
// a word in `NOT_ASKED` on why it has none; the test holds both to that.

import {
  CONNECTOR_ANCHORS,
  MCP_SECTION_ID,
  tabShown,
  type SettingsFeatures,
  type SettingsTab,
} from "../settings/registry";
import type { SetupLeft } from "../../lib/types";
import { say } from "../../kit/lib/words";

export type Level = "quick" | "detailed" | "everything";
export const LEVELS: readonly Level[] = ["quick", "detailed", "everything"];
export const LEVEL_NAMES: Record<Level, string> = {
  quick: say("Quick"),
  detailed: say("Detailed"),
  everything: say("Everything"),
};

/** Setup's own pages. `much` comes before the count: it decides what there is to count. */
export type OwnStep =
  "much" | "look" | "add" | "projects" | "think" | "models" | "vault" | "sees" | "done";

export interface Screen {
  id: string;
  /** From which level on it is asked. */
  from: "detailed" | "everything";
  title: string;
  /** One line under the title. */
  say?: string;
  /** Under its title over the whole width, two panels beside each other, rather than in a column beside it. */
  wide?: boolean;
  parts: readonly {
    tab: SettingsTab;
    sections: readonly string[];
    /** Further ones when everything is asked. */
    more?: readonly string[];
  }[];
}

type Chapter = { name: string; steps: readonly (Exclude<OwnStep, "much"> | Screen)[] };

const CHAPTERS: readonly Chapter[] = [
  {
    name: say("Look"),
    steps: [
      "look",
      {
        id: "reading",
        from: "detailed",
        title: say("How easy should PM be to read?"),
        say: say("A change shows at once, here and in the example."),
        parts: [
          { tab: "look", sections: ["sec-look-type"] },
          {
            tab: "accessibility",
            sections: ["sec-a11y-contrast", "sec-a11y-density", "sec-a11y-color"],
          },
        ],
      },
      {
        id: "feel",
        from: "everything",
        title: say("How should PM feel?"),
        say: say("How much it shows, how round it is and how much moves."),
        parts: [
          { tab: "look", sections: ["sec-look-level", "sec-look-motion", "sec-look-settings"] },
        ],
      },
    ],
  },
  { name: say("Your things"), steps: ["add", "projects"] },
  {
    name: say("AI"),
    steps: [
      "think",
      "models",
      {
        id: "battery",
        from: "detailed",
        title: say("What should happen on battery?"),
        say: say("A model on this computer uses a lot of power."),
        parts: [{ tab: "ai", sections: ["sec-localai-power"] }],
      },
      {
        id: "helpers",
        from: "detailed",
        title: say("What else should AI help with?"),
        say: say("Both use your background model."),
        parts: [{ tab: "ai", sections: ["sec-ai-review", "sec-ai-memory"] }],
      },
    ],
  },
  {
    name: say("Your vault"),
    steps: [
      "vault",
      {
        id: "files",
        from: "everything",
        title: say("How should PM read your files?"),
        parts: [{ tab: "search", sections: ["sec-search-files"] }],
      },
      {
        id: "data",
        from: "everything",
        title: say("Where should PM keep your data?"),
        parts: [{ tab: "data", sections: ["sec-data-data"] }],
      },
    ],
  },
  {
    name: say("Assistant"),
    steps: [
      {
        id: "assistant",
        from: "detailed",
        title: say("What may PM do for you?"),
        say: say("This is your assistant. You talk to it on Focus."),
        // The plan comes up under it once the assistant is switched on.
        parts: [{ tab: "assistant", sections: ["sec-assistant-may", "sec-assistant-plan"] }],
      },
      {
        id: "chats",
        from: "detailed",
        title: say("What may PM look up in a chat?"),
        parts: [
          { tab: "assistant", sections: ["sec-assistant-chats"] },
          { tab: "search", sections: ["sec-search-web"] },
        ],
      },
      "sees",
      {
        id: "voice",
        from: "everything",
        title: say("How should PM listen and speak?"),
        parts: [
          {
            tab: "voice",
            sections: ["sec-voice-by", "sec-voice-aloud", "sec-voice-tidy"],
          },
        ],
      },
    ],
  },
  {
    name: say("Your day"),
    steps: [
      {
        id: "day",
        from: "detailed",
        title: say("How should PM show your day?"),
        parts: [
          {
            tab: "general",
            sections: ["sec-general-focus", "sec-general-timezone", "sec-general-region"],
          },
        ],
      },
      {
        id: "open",
        from: "detailed",
        title: say("How should PM open?"),
        say: say("One keyboard shortcut brings it up over whatever you are doing."),
        parts: [{ tab: "general", sections: ["sec-general-open"] }],
      },
      {
        id: "around",
        from: "everything",
        title: say("How should you get around PM?"),
        parts: [
          {
            tab: "general",
            sections: ["sec-general-nav", "sec-general-help", "sec-general-updates"],
          },
          { tab: "accessibility", sections: ["sec-a11y-keys"] },
        ],
      },
      {
        id: "power",
        from: "everything",
        title: say("Should PM save power?"),
        say: say("Worth it on a laptop. It is off until you choose it."),
        parts: [{ tab: "power", sections: ["sec-power-saving", "sec-power-what"] }],
      },
    ],
  },
  {
    name: say("Safety"),
    steps: [
      {
        id: "lock",
        from: "detailed",
        title: say("Who may open PM?"),
        parts: [{ tab: "data", sections: ["sec-data-applock"] }],
      },
      {
        id: "record",
        from: "everything",
        title: say("What may PM record?"),
        say: say(
          "It stays on this computer. If something goes wrong, you can make a report with nothing private in it, and send that.",
        ),
        parts: [{ tab: "data", sections: ["sec-data-record"] }],
      },
      {
        id: "backup",
        from: "detailed",
        title: say("Where should PM keep backups?"),
        say: say(
          "There’s no way to recover a backup without its passphrase, so keep it somewhere safe.",
        ),
        parts: [
          {
            tab: "backup",
            sections: ["sec-backup-passphrase", "sec-backup-places", "sec-backup-auto"],
            more: ["sec-backup-mods", "sec-backup-copies"],
          },
        ],
      },
      {
        id: "apps",
        from: "everything",
        title: say("Which apps may ask PM?"),
        parts: [{ tab: "apps", sections: [MCP_SECTION_ID] }],
      },
      {
        id: "developer",
        from: "everything",
        title: say("Do you make mods for PM?"),
        parts: [{ tab: "developer", sections: ["sec-dev-mode"] }],
      },
    ],
  },
  { name: say("Finish"), steps: ["done"] },
];

/** Settings' sections that no screen shows, and why. */
export const NOT_ASKED: Record<string, string> = {
  // Setup's own questions ask them.
  "sec-general-appearance": "look",
  "sec-general-language": "much",
  "sec-ai-keys": "think",
  "sec-ai-computer": "think",
  "sec-ai-models": "models",
  [CONNECTOR_ANCHORS.google]: "add",
  [CONNECTOR_ANCHORS.microsoft]: "add",
  [CONNECTOR_ANCHORS.apple]: "add",
  [CONNECTOR_ANCHORS.otherMail]: "add",
  [CONNECTOR_ANCHORS.device]: "add",
  [CONNECTOR_ANCHORS.links]: "add",
  [CONNECTOR_ANCHORS.calendars]: "add",
  [CONNECTOR_ANCHORS.people]: "add",
  [CONNECTOR_ANCHORS.files]: "add",
  [CONNECTOR_ANCHORS.mail]: "add",
  [CONNECTOR_ANCHORS.signIns]: "add",
  [CONNECTOR_ANCHORS.speed]: "add",
  // Nobody is asked for it before they look for it.
  [CONNECTOR_ANCHORS.health]: "by itself",
  [CONNECTOR_ANCHORS.healthFiles]: "the same",
  // The same setting as on another page.
  "sec-a11y-text": "reading",
  "sec-a11y-font": "reading",
  "sec-a11y-motion": "feel",
  "sec-power-models": "battery",
  // Nobody is asked for it before they have PM on a phone.
  "sec-devices-linked": "by itself",
  "sec-devices-how": "by itself",
  // Lists, tools and information: nothing to choose.
  "sec-general-setup": "this is it",
  "sec-ai-usage": "information; a limit is set beside its key",
  "sec-assistant-waiting": "a list",
  "sec-assistant-watching": "set elsewhere",
  "sec-assistant-reads": "sees",
  "sec-assistant-log": "a list",
  "sec-assistant-apps": "a list",
  "sec-assistant-try": "a tool",
  "sec-ai-local-models": "a list",
  "sec-power-more": "a list",
  "sec-devices-both": "a list",
  "sec-localai-lifecycle": "a detail",
  "sec-data-remove": "a tool",
  "sec-data-license": "information",
  "sec-backup-save": "a tool",
  "sec-backup-restore": "a tool",
  "sec-storage-builtin": "information",
  "sec-storage-mods": "information",
  "sec-storage-old": "a tool",
  "sec-dev-languages": "a test",
  "sec-dev-api": "information",
  "sec-dev-endpoints": "information",
  "sec-dev-limits": "information",
  "sec-dev-running": "information",
  "sec-dev-testmods": "a tool",
  "sec-dev-testkeys": "a tool",
};

const isScreen = (s: Chapter["steps"][number]): s is Screen => typeof s !== "string";

export const SCREENS: readonly Screen[] = CHAPTERS.flatMap((c) => c.steps.filter(isScreen));
/** The steps with an example of PM beside them. */
export const WITH_EXAMPLE: readonly string[] = ["look", "reading", "feel"];
export const screenOf = (id: string): Screen | undefined => SCREENS.find((s) => s.id === id);

export interface Plan {
  level: Level;
  features: SettingsFeatures;
  /** Whether PM has projects to show. */
  projects: boolean;
  /** Not on a second run: the vault is in use. */
  vault: boolean;
  /** PM has, or is getting, a model to work with. */
  ai: boolean;
  /** There is a battery, and a model in the cloud and one on this computer to choose between on it. */
  battery: boolean;
  /** PM can lock itself on this computer. */
  lock: boolean;
  /** Screens a link led to that this level doesn't ask. */
  also: readonly string[];
}

const there = (screen: Screen, features: SettingsFeatures) =>
  screen.parts.some((p) => tabShown(p.tab, features));

/** The chapters and their steps, for the bar on top and for what comes next. */
export function chaptersOf(plan: Plan): { name: string; steps: string[] }[] {
  const asks = (s: Screen) =>
    plan.also.includes(s.id) ||
    (LEVELS.indexOf(plan.level) >= LEVELS.indexOf(s.from) &&
      there(s, plan.features) &&
      (s.id !== "lock" || plan.lock) &&
      (s.id !== "battery" || plan.battery) &&
      (s.id !== "helpers" || plan.ai));
  return CHAPTERS.map(({ name, steps }) => ({
    name,
    steps: steps
      .filter((s) =>
        isScreen(s)
          ? asks(s)
          : s === "projects"
            ? plan.projects
            : s === "vault"
              ? plan.vault
              : s === "models"
                ? plan.ai && plan.level !== "quick"
                : s === "sees"
                  ? plan.level === "everything"
                  : true,
      )
      .map((s) => (isScreen(s) ? s.id : s)),
  })).filter((c) => c.steps.length > 0);
}

/** The sections of a part that this level shows. */
export const sectionsAt = (part: Screen["parts"][number], level: Level): readonly string[] =>
  level === "everything" ? [...part.sections, ...(part.more ?? [])] : part.sections;

/** The step a link to a page of Settings leads to in setup, or null where there is none. */
export function stepFor(tab: SettingsTab, features: SettingsFeatures): string | null {
  if (tab === "connectors") return "add";
  if (tab === "ai") return "think";
  const screen = SCREENS.find((s) => s.parts.some((p) => p.tab === tab) && there(s, features));
  return screen?.id ?? null;
}

/** The screen a section is on. */
export const screenWith = (section: string): Screen | undefined =>
  SCREENS.find((s) => s.parts.some((p) => [...p.sections, ...(p.more ?? [])].includes(section)));

/** Where a first set-up that was left goes on. What is kept with it isn't everything that was answered: a key
 *  still being typed is gone, and so is what the vault's page said before it was written. So never past one of
 *  those pages. What PM has found is only read, so it goes on after that. */
export function goOnAt(left: SetupLeft, aiChosen: boolean): string {
  const order = CHAPTERS.flatMap((c) => c.steps.map((s) => (isScreen(s) ? s.id : s)));
  const no = (s: string) => order.indexOf(s);
  let step = left.step === "projects" ? "think" : left.step;
  if (no(step) < 0) return "look";
  if (!left.vault_written && no(step) > no("vault")) step = "vault";
  if (!aiChosen && no(step) > no("think")) step = "think";
  return step;
}

/** Where a setup run again was left, on this computer. */
export interface Place {
  level: Level;
  step: string;
}
const KEY = "pm.setup.place";

export function readPlace(): Place | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Place> | null;
    if (!kept?.level || !LEVELS.includes(kept.level) || typeof kept.step !== "string") return null;
    return { level: kept.level, step: kept.step };
  } catch {
    return null;
  }
}

/** Keep it, or forget it at the end. */
export function writePlace(place: Place | null): void {
  try {
    if (place) localStorage.setItem(KEY, JSON.stringify(place));
    else localStorage.removeItem(KEY);
  } catch {
    /* best-effort: setup then begins at the beginning */
  }
}
