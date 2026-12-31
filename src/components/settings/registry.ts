// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The single source of truth for the Settings surface: every tab, the group it sits in, its rail
// icon, and its sections. `SettingsView` renders the rail and the list of sections straight from this — add
// a tab or a section here and the rail, grouping, icons, list and search all follow.
//
// The rail has five headings (look and feel, AI, connections, safety, advanced) and each tab is a page
// under one. A tab's label is also how the rest of PM, Rust's messages included, sends people to it
// ("Settings → Connectors"), so renaming one is a search through both.
//
// Adding a TAB:      append a `SettingsTabDef` to the right group, add an icon in `tabIcons.tsx`, and
//                    render its component behind `{tab === "<id>" && …}` in `SettingsView`.
// Adding a SECTION:  add a `{ id, label }` here, a picture for it in `sectionIcons.ts`, AND put that same
//                    `id` on the section's element in the tab component as `id="<id>"
//                    data-settings-section`. The two must match: that id is what is shown when the section
//                    is picked, and what search scrolls to. Sections whose content is a whole
//                    self-contained component are wrapped in a bare `<div id data-settings-section>`.
// Anything on a page that is outside its sections (an error, a status) shows above whichever is open.
// A tab with `sections: []` is one self-contained surface and has no list.

import type { ConnectorGrouping } from "../../lib/connectorGrouping";
import type { ComponentType, SVGProps } from "react";

import { LOCALAI_SECTIONS, type SectionId } from "../localai/sections";
import {
  AccessibilityIcon,
  AiIcon,
  AppsIcon,
  AssistantIcon,
  BackupIcon,
  ConnectorsIcon,
  DataIcon,
  DeveloperIcon,
  GeneralIcon,
  LocalAiIcon,
  LookIcon,
  SearchIcon,
  StorageIcon,
  VoiceIcon,
} from "./tabIcons";

/** The Connected apps section's anchor id, on the page of that name. */
export const MCP_SECTION_ID = "sec-data-apps";

/** Anchors on the Connectors page: its sections, and each provider's Contacts block, which is only a place
 *  a deep link lands (People's Import… lands
 *  on Google Contacts, or on the Google group while its sign-in isn't set up; on Apple Contacts for
 *  Apple; on Outlook Contacts or the Microsoft group as for Google). */
export const CONNECTOR_ANCHORS = {
  device: "sec-connectors-device",
  google: "sec-connectors-google",
  googleContacts: "sec-connectors-contacts",
  googleMail: "sec-connectors-gmail",
  microsoft: "sec-connectors-microsoft",
  outlookContacts: "sec-connectors-outlook-contacts",
  microsoftMail: "sec-connectors-outlook-mail",
  apple: "sec-connectors-apple",
  appleContacts: "sec-connectors-apple-contacts",
  otherMail: "sec-connectors-other-mail",
  links: "sec-connectors-links",
  // Sorted by kind, the page has these sections, and the ones above are places inside them.
  calendars: "sec-connectors-calendars",
  people: "sec-connectors-people",
  files: "sec-connectors-files",
  mail: "sec-connectors-mail",
  signIns: "sec-connectors-sign-ins",
  /** The iCloud mailboxes, only there when the page is sorted by kind. */
  appleMail: "sec-connectors-apple-mail",
  speed: "sec-connectors-speed",
} as const;

/** What search needs for each Local AI section, beside the tab's own list of them. */
const LOCALAI_FINDING: Record<SectionId, { hint: string; keywords: string }> = {
  "sec-localai-start": {
    hint: "Where you are and what to do next",
    keywords: "local offline ollama start set up status",
  },
  "sec-localai-endpoint": {
    hint: "The program that runs models here",
    keywords: "server endpoint ollama lm studio llama address url port",
  },
  "sec-localai-roles": {
    hint: "Which jobs run on this computer",
    keywords: "roles assign chat background offline private",
  },
  "sec-localai-power": {
    hint: "What changes when you unplug",
    keywords: "battery power laptop energy",
  },
  "sec-localai-lifecycle": {
    hint: "When a model is loaded and released",
    keywords: "memory ram vram unload release tray idle",
  },
  "sec-localai-models": {
    hint: "Models you can get",
    keywords: "models download install catalogue",
  },
  "sec-localai-downloaded": {
    hint: "Models already here",
    keywords: "downloaded installed delete models disk",
  },
  "sec-localai-machine": {
    hint: "What this computer can run",
    keywords: "hardware gpu ram processor specs",
  },
};

export type SettingsTab =
  | "look"
  | "accessibility"
  | "general"
  | "ai"
  | "assistant"
  | "localai"
  | "search"
  | "voice"
  | "connectors"
  | "apps"
  | "data"
  | "backup"
  | "storage"
  | "developer";

export interface SettingsSectionDef {
  /** Must equal an `id=` on a `[data-settings-section]` element inside the tab's component. */
  id: string;
  label: string;
  /** One line under the name in a search result. */
  hint: string;
  /** Words a person might type to find it, the old names of things that have moved among them. */
  keywords: string;
  /** On the Connectors page: the grouping this section belongs to; both, where it isn't said. */
  by?: ConnectorGrouping;
}

export interface SettingsTabDef {
  id: SettingsTab;
  label: string;
  /** As on a section: what a search result for the whole page says, and what finds it. */
  hint: string;
  keywords: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** The page's sections, in order. Empty: the page is one self-contained surface. */
  sections: readonly SettingsSectionDef[];
}

export interface SettingsGroupDef {
  /** One of the five things Settings is about, and the heading its pages sit under in the rail. */
  header: string;
  tabs: readonly SettingsTabDef[];
}

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  {
    header: "Look and feel",
    tabs: [
      {
        id: "look",
        label: "Look",
        Icon: LookIcon,
        hint: "Looks, colours, font, corners and motion",
        keywords: "appearance theme style system design",
        sections: [
          {
            id: "sec-general-appearance",
            label: "Look and colours",
            hint: "The seven looks, colour schemes, light or dark",
            keywords:
              "appearance theme style system mode dark light night day sunrise sunset location accent colour color scheme daybook front strip skylight plain poster margin dots dotted background grid spacing size",
          },
          {
            id: "sec-look-type",
            label: "Font and size",
            hint: "The typeface and how big the text is",
            keywords:
              "font typeface serif mono atkinson text size bigger smaller zoom scale appearance",
          },
          {
            id: "sec-look-level",
            label: "How much shows",
            hint: "Glance, Day or Everything",
            keywords:
              "depth detail level min standard power glance day everything models in use footer density",
          },
          {
            id: "sec-look-motion",
            label: "Corners and motion",
            hint: "Square or round, and how much moves",
            keywords:
              "corners rounded square soft animation animations motion calm transitions click ripple ripples cursor pointer",
          },
          {
            id: "sec-look-settings",
            label: "Settings layout",
            hint: "One section at a time, or a board",
            keywords: "settings layout board side submenu panels menu columns",
          },
        ],
      },
      {
        id: "accessibility",
        label: "Accessibility",
        Icon: AccessibilityIcon,
        hint: "Text, contrast, touch targets, motion and keys",
        keywords: "a11y disability vision",
        sections: [
          {
            id: "sec-a11y-text",
            label: "Text size",
            hint: "Make all the text bigger or smaller",
            keywords: "font size zoom scale large small bigger reading",
          },
          {
            id: "sec-a11y-contrast",
            label: "Contrast",
            hint: "Stronger text and edges",
            keywords: "high contrast aaa readability faint bright",
          },
          {
            id: "sec-a11y-density",
            label: "Density",
            hint: "Larger buttons and touch targets",
            keywords: "touch targets click size comfortable touchscreen spacing controls",
          },
          {
            id: "sec-a11y-motion",
            label: "Motion",
            hint: "Turn animations down or off",
            keywords: "reduce motion animation animations transitions calm",
          },
          {
            id: "sec-a11y-font",
            label: "Legible font",
            hint: "Use Atkinson Hyperlegible",
            keywords: "font atkinson hyperlegible dyslexia readable typeface",
          },
          {
            id: "sec-a11y-color",
            label: "Colour",
            hint: "A colour-blind-safe palette",
            keywords: "color colour blind blindness okabe palette status",
          },
          {
            id: "sec-a11y-keys",
            label: "Keyboard",
            hint: "Single-key shortcuts",
            keywords: "keyboard shortcuts keys hotkeys speech input",
          },
        ],
      },
      {
        id: "general",
        label: "General",
        Icon: GeneralIcon,
        hint: "Focus, opening PM, time zone, region format, help and setup",
        keywords: "preferences",
        sections: [
          {
            id: "sec-general-focus",
            label: "Focus",
            hint: "Where the daily briefing shows",
            keywords: "briefing floating sidebar always on top tray menu bar icon dashboard today",
          },
          {
            id: "sec-general-open",
            label: "Open from anywhere",
            hint: "A key that opens PM",
            keywords: "hotkey shortcut global key copilot quick open desktop",
          },
          {
            id: "sec-general-nav",
            label: "Sidebar and calendar",
            hint: "Sidebar tabs and how the calendar opens",
            keywords:
              "tabs pin hide order navigation calendar swipe scroll arrow keys days opens where you left it mods notice",
          },
          {
            id: "sec-general-timezone",
            label: "Time zone",
            hint: "Which day counts as today",
            keywords: "timezone time zone travel location clock region today",
          },
          {
            id: "sec-general-region",
            label: "Region format",
            hint: "How times, numbers and money are written",
            keywords:
              "region format locale clock 12 24 hour am pm british american uk us numbers money currency month weekday names",
          },
          {
            id: "sec-general-help",
            label: "Help mode",
            hint: "Hover to see what things do",
            keywords: "help explain tips tooltips hints",
          },
          {
            id: "sec-general-setup",
            label: "Run setup again",
            hint: "The setup steps again, or every setting in turn",
            keywords: "onboarding setup wizard first run start again tour welcome all settings",
          },
        ],
      },
    ],
  },
  {
    header: "AI",
    tabs: [
      {
        id: "ai",
        label: "AI & Models",
        Icon: AiIcon,
        hint: "Keys, models and what they cost",
        keywords: "llm assistant openrouter anthropic claude gemini openai",
        sections: [
          {
            id: "sec-ai-models",
            label: "Models",
            hint: "Which models chat, background work and the assistant use",
            keywords: "model chat background assistant cloud fallback switch list free",
          },
          {
            id: "sec-ai-keys",
            label: "API keys",
            hint: "Your OpenRouter key",
            keywords: "api key openrouter sign in account token credentials",
          },
          {
            id: "sec-ai-direct",
            label: "Your own keys",
            hint: "Keys from the model makers",
            keywords: "anthropic claude gemini google direct api key provider",
          },
          {
            id: "sec-ai-review",
            label: "Filing suggestions",
            hint: "Suggested places for your documents",
            keywords: "review filing tags projects suggestions automatic",
          },
          {
            id: "sec-ai-memory",
            label: "Import AI memory",
            hint: "Bring memory over from another assistant",
            keywords: "import memory chatgpt claude preferences teach",
          },
          {
            id: "sec-ai-usage",
            label: "Usage & cost",
            hint: "What you have spent",
            keywords: "usage cost spend money price tokens limit budget daily",
          },
        ],
      },
      {
        id: "assistant",
        label: "Assistant",
        Icon: AssistantIcon,
        hint: "What it may do, what it reads and what it changed",
        keywords: "assistant agent focus tab on off",
        sections: [
          {
            id: "sec-assistant-may",
            label: "What it may do",
            hint: "On or off, contacts, small changes and its model",
            keywords:
              "assistant on off switch contacts ask first just do it permission texting answers focus model",
          },
          {
            id: "sec-assistant-waiting",
            label: "Waiting for your yes",
            hint: "Changes it or an app suggests",
            keywords: "suggestions suggested changes approve yes no apps claude code",
          },
          {
            id: "sec-assistant-plan",
            label: "Daily plan",
            hint: "When it plans your day, and what that may cost",
            keywords: "plan my day morning hour briefing limit cost dollars",
          },
          {
            id: "sec-assistant-log",
            label: "What it changed",
            hint: "Every change, with Undo",
            keywords: "undo log history changes changed tasks",
          },
          {
            id: "sec-assistant-apps",
            label: "What apps asked it",
            hint: "Questions from other apps, and the answers",
            keywords: "asked questions answers claude code",
          },
          {
            id: "sec-assistant-watching",
            label: "Watching",
            hint: "Documents it reads for what is new",
            keywords: "watch watched documents folders new entries",
          },
          {
            id: "sec-assistant-chats",
            label: "What chats can see",
            hint: "Ask, always or never, for each kind of data",
            keywords: "chat access allow permission pm data calendar tasks files contacts privacy",
          },
          {
            id: "sec-assistant-reads",
            label: "What the assistant reads",
            hint: "Everything it takes from PM, line by line",
            keywords: "reads exact text sources privacy tokens",
          },
          {
            id: "sec-assistant-try",
            label: "Try the changes",
            hint: "Developer mode only",
            keywords: "developer try test suggest",
          },
        ],
      },
      {
        id: "localai",
        label: "Local AI",
        Icon: LocalAiIcon,
        hint: "Run models on this computer",
        keywords: "local offline ollama private on this computer device llm model server",
        // From the tab's own list, so the rail, the tab's order and the copy that names a section
        // can't drift apart. Add or rename a Local AI section there, not here.
        sections: LOCALAI_SECTIONS.map(({ id, label }) => ({ id, label, ...LOCALAI_FINDING[id] })),
      },
      {
        id: "search",
        label: "Search",
        Icon: SearchIcon,
        hint: "Searching your files and the web",
        keywords: "find",
        sections: [
          {
            id: "sec-search-files",
            label: "Your files",
            hint: "Search language and re-ranking",
            keywords: "search language english multilingual embeddings rerank reindex index files",
          },
          {
            id: "sec-search-web",
            label: "Web search",
            hint: "Let chat search the web",
            keywords: "web internet brave search key online",
          },
        ],
      },
      {
        id: "voice",
        label: "Voice",
        Icon: VoiceIcon,
        hint: "Turning speech into words",
        keywords: "speech dictation dictate microphone talk speak transcribe",
        sections: [
          {
            id: "sec-voice-by",
            label: "Who writes down what you say",
            hint: "This computer, OpenRouter, OpenAI or ElevenLabs",
            keywords: "cloud private local openrouter openai elevenlabs scribe key language",
          },
          {
            id: "sec-voice-tidy",
            label: "Tidy up what you said",
            hint: "No “um”s, and mended sentences",
            keywords: "clean filler words punctuation grammar um background model rewrite",
          },
          {
            id: "sec-voice-model",
            label: "Speech model on this computer",
            hint: "The model that turns speech into words",
            keywords:
              "download nemotron nvidia x-asr chinese german hindi language offline private remove",
          },
          {
            id: "sec-voice-try",
            label: "Try it on this computer",
            hint: "Whether this computer keeps up",
            keywords: "test speed slow fast delay memory processor",
          },
        ],
      },
    ],
  },
  {
    header: "Connections",
    tabs: [
      {
        id: "connectors",
        label: "Connectors",
        Icon: ConnectorsIcon,
        hint: "Calendars, drives, contacts and folders",
        keywords: "gmail email account accounts sync import link sign in",
        sections: [
          {
            id: CONNECTOR_ANCHORS.google,
            label: "Google",
            hint: "Calendar, Contacts, Drive and Gmail",
            keywords:
              "google gmail mail email inbox calendar drive sheets docs contacts account sign in link sync",
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.microsoft,
            label: "Microsoft",
            hint: "Calendar, Contacts, OneDrive and Mail",
            keywords:
              "microsoft outlook hotmail live office 365 mail email inbox onedrive calendar contacts people account sign in link sync",
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.apple,
            label: "Apple (iCloud)",
            hint: "Calendar, Contacts, Mail and iCloud Drive",
            keywords:
              "apple icloud drive files calendar contacts mail email inbox app password account link sync",
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.otherMail,
            label: "Other email",
            hint: "Yahoo, Fastmail, work, school or your own domain",
            keywords:
              "mail email inbox imap server password yahoo aol fastmail gmx web.de zoho work school university domain account link sync",
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.device,
            label: "Folders on this computer",
            hint: "Files in the folders you choose",
            keywords: "folder folders local files device import",
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.links,
            label: "Calendar subscriptions",
            hint: "Any calendar by its private link",
            keywords: "ics ical subscription feed calendar link",
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.calendars,
            label: "Calendar",
            hint: "Google, Outlook, iCloud and calendar links",
            keywords:
              "calendar events google microsoft outlook apple icloud ics ical subscription subscriptions feed link account sign in sync",
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.people,
            label: "Contacts",
            hint: "Google, Outlook and iCloud",
            keywords:
              "contacts people google microsoft outlook apple icloud account sign in link sync",
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.files,
            label: "Files and cloud storage",
            hint: "Drive, OneDrive, iCloud Drive and folders",
            keywords:
              "files cloud storage google drive sheets docs microsoft onedrive apple icloud folder folders local device import account sign in sync",
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.mail,
            label: "Email",
            hint: "Gmail, Outlook, iCloud Mail and others",
            keywords:
              "mail email inbox google gmail microsoft outlook hotmail live apple icloud imap server yahoo aol fastmail gmx zoho work school university account sign in link sync",
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.signIns,
            label: "Google and Microsoft sign-in",
            hint: "The app each one lets PM in through",
            keywords:
              "google microsoft sign in client id secret credentials project setup set up apple",
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.speed,
            label: "Indexing speed",
            hint: "Fast, or gentle on this computer",
            keywords: "indexing speed fast gentle slow processor",
          },
        ],
      },
      {
        id: "apps",
        label: "Connected apps",
        Icon: AppsIcon,
        hint: "Let other apps ask PM",
        keywords:
          "mcp model context protocol apps integration claude desktop cursor access token revoke pair connect",
        // The page is left off the rail where PM doesn't offer connected apps (`tabShown`).
        sections: [],
      },
    ],
  },
  {
    header: "Safety",
    tabs: [
      {
        id: "data",
        label: "Data & Security",
        Icon: DataIcon,
        hint: "Your vault, app lock and removing data",
        keywords: "data security privacy safety encryption vault",
        sections: [
          // Data and Vault merged into one section (#712) — the split was the incident. The id
          // is the surviving one of the two, deliberately: changing it breaks the in-rail
          // sub-nav and `scrollToSection` then silently no-ops.
          {
            id: "sec-data-data",
            label: "Your data",
            hint: "Where it is kept, export and wipe",
            keywords:
              "data vault passphrase encryption export wipe delete folder move share privacy recovery",
          },
          {
            id: "sec-data-applock",
            label: "App lock",
            hint: "Lock PM when you step away",
            keywords: "app lock password passphrase pin unlock security privacy fingerprint",
          },
          {
            id: "sec-data-record",
            label: "What PM records",
            hint: "Failures, slow moments and what you do",
            keywords:
              "record log logs errors failures crash slow freeze report bug diagnostics telemetry actions usage activity history",
          },
          {
            id: "sec-data-remove",
            label: "Remove data",
            hint: "Take PM's data off this computer",
            keywords: "remove uninstall erase delete everything",
          },
          {
            id: "sec-data-license",
            label: "Licence",
            hint: "The terms PM is under",
            keywords: "license licence agpl open source copyright",
          },
        ],
      },
      {
        id: "backup",
        label: "Backup",
        Icon: BackupIcon,
        hint: "Back up, restore and schedule",
        keywords:
          "backup back up restore recover recovery passphrase export file schedule encrypted cloud keep last copy",
        sections: [
          {
            id: "sec-backup-passphrase",
            label: "Backup passphrase",
            hint: "The passphrase that locks your backups",
            keywords: "passphrase password encrypt recovery",
          },
          {
            id: "sec-backup-save",
            label: "Save a backup now",
            hint: "Save a backup today",
            keywords: "save export file proton google drive folder",
          },
          {
            id: "sec-backup-places",
            label: "Where backups go",
            hint: "Cloud drives and folders",
            keywords: "proton google drive folder cloud destination connect keep last",
          },
          {
            id: "sec-backup-auto",
            label: "Automatic backups",
            hint: "A backup on a schedule",
            keywords: "schedule daily weekly automatic keep last",
          },
          {
            id: "sec-backup-mods",
            label: "Mods in your backups",
            hint: "Whether what mods saved goes in too",
            keywords: "mods mod data saved include",
          },
          {
            id: "sec-backup-restore",
            label: "Restore a backup",
            hint: "Bring a backup back",
            keywords: "restore recover import backup file",
          },
        ],
      },
      {
        id: "storage",
        label: "Storage",
        Icon: StorageIcon,
        hint: "What takes up space",
        keywords:
          "storage disk space size big delete free up old vaults copies cache mods downloads",
        sections: [
          {
            id: "sec-storage-builtin",
            label: "Built in",
            hint: "What PM itself takes up",
            keywords: "disk space size database documents models",
          },
          {
            id: "sec-storage-mods",
            label: "Mods",
            hint: "What each mod takes up",
            keywords: "mods disk space size data",
          },
          {
            id: "sec-storage-old",
            label: "Old vaults and copies",
            hint: "Leftovers you can clear",
            keywords: "old vaults copies delete free up space",
          },
        ],
      },
    ],
  },
  {
    header: "Advanced",
    tabs: [
      {
        id: "developer",
        label: "Developer",
        Icon: DeveloperIcon,
        hint: "Developer mode and tools for mods",
        keywords: "advanced developer dev mods debug",
        sections: [
          {
            id: "sec-dev-mode",
            label: "Developer mode",
            hint: "Unsigned mods and developer tools",
            keywords: "developer mode dev tools unsigned mods",
          },
          {
            id: "sec-dev-api",
            label: "API version",
            hint: "What mods can build against",
            keywords: "api version mod kit",
          },
          {
            id: "sec-dev-endpoints",
            label: "Endpoints",
            hint: "The calls a mod can make",
            keywords: "endpoints calls permissions reference",
          },
          {
            id: "sec-dev-limits",
            label: "Limits",
            hint: "What a mod may use",
            keywords: "limits memory quota rate",
          },
          {
            id: "sec-dev-running",
            label: "Running now",
            hint: "Mods that are running",
            keywords: "running processes mods active",
          },
          {
            id: "sec-dev-testmods",
            label: "Load a test mod",
            hint: "Try a mod from a folder",
            keywords: "test mod folder load sideload",
          },
          {
            id: "sec-dev-testkeys",
            label: "Test keys",
            hint: "Keys for testing mods",
            keywords: "test keys signing",
          },
        ],
      },
    ],
  },
];

/** Every tab, flattened out of the groups — the order the rail renders them in. */
export const SETTINGS_TABS: readonly SettingsTabDef[] = SETTINGS_GROUPS.flatMap((g) => g.tabs);

/** The switches that decide whether a tab exists at all (Mods spec §2: when a feature is off, its
 *  UI is gone). Only Local AI today; a new switched feature adds a field and its tab's line in
 *  `tabShown`. */
export interface SettingsFeatures {
  localAi: boolean;
  /** Whether PM offers connected apps on this computer (`mcpOffered`, decided in Rust). */
  apps: boolean;
  /** Voice input is on: the Voice mod runs. */
  voice: boolean;
  /** How the Connectors page is sorted now: search offers only the sections it has then. */
  connectorsBy?: ConnectorGrouping;
}

/** Whether a tab is on the rail with these features. */
export function tabShown(id: SettingsTab, features: SettingsFeatures): boolean {
  if (id === "localai") return features.localAi;
  if (id === "apps") return features.apps;
  if (id === "voice") return features.voice;
  return true;
}

/** The rail with every switched-off tab left out, and any group that leaves empty dropped with
 *  its heading. Pure, so what the rail can show is tested rather than seen. */
export function visibleGroups(
  groups: readonly SettingsGroupDef[],
  features: SettingsFeatures,
): SettingsGroupDef[] {
  return groups
    .map((g) => ({ ...g, tabs: g.tabs.filter((t) => tabShown(t.id, features)) }))
    .filter((g) => g.tabs.length > 0);
}

/** Where the reader lands when the open tab vanishes: the first tab left in its group, which for
 *  Local AI is AI & Models, where the switch's way back on lives; the first page of all if the whole group went.
 *  The open tab itself while it is still shown. */
export function fallbackTab(
  open: SettingsTab,
  groups: readonly SettingsGroupDef[],
  features: SettingsFeatures,
): SettingsTab {
  if (tabShown(open, features)) return open;
  const group = groups.find((g) => g.tabs.some((t) => t.id === open));
  return group?.tabs.find((t) => tabShown(t.id, features))?.id ?? "look";
}

/** A tab's sections (none if it is one self-contained surface). */
export function sectionsFor(id: SettingsTab): readonly SettingsSectionDef[] {
  return SETTINGS_TABS.find((t) => t.id === id)?.sections ?? [];
}

/** The end of a page that can be put back as it came (`TabResetSection`). Every such page has one, so it is
 *  listed with the page's own sections and not in the registry. */
export const RESET_SECTION: SettingsSectionDef = {
  id: "sec-reset",
  label: "Reset this page",
  hint: "Back to how it came",
  keywords: "",
};

/** One thing Settings search can take a person to. */
export interface SettingsHit {
  tab: SettingsTab;
  /** The section's anchor, or null for the page itself. */
  section: string | null;
  name: string;
  /** The page it is on. */
  page: string;
  hint: string;
}

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Every typed word begins some word of the text. */
function says(text: string, typed: readonly string[]): boolean {
  const words = wordsOf(text);
  return typed.every((t) => words.some((w) => w.startsWith(t)));
}

/** How well an entry answers: by its name, then by its keywords, then only by its hint or page. */
function rank(
  typed: readonly string[],
  name: string,
  keywords: string,
  rest: string,
): number | null {
  if (says(name, typed)) return 0;
  if (says(`${name} ${keywords}`, typed)) return 1;
  return says(`${name} ${keywords} ${rest}`, typed) ? 2 : null;
}

/** The pages and sections that answer a query, best first. Only what the rail shows with these
 *  features, so a result never leads to a page that isn't there. A page with sections is offered
 *  itself only when its name is typed, or when none of its sections answers. */
export function searchSettings(query: string, features: SettingsFeatures): SettingsHit[] {
  const typed = wordsOf(query);
  if (typed.length === 0) return [];
  const found: { score: number; hit: SettingsHit }[] = [];
  for (const group of visibleGroups(SETTINGS_GROUPS, features)) {
    for (const tab of group.tabs) {
      const sections = tab.sections.flatMap((s) => {
        if (s.by && s.by !== (features.connectorsBy ?? "company")) return [];
        const score = rank(typed, s.label, s.keywords, `${s.hint} ${tab.label}`);
        const hit = { tab: tab.id, section: s.id, name: s.label, page: tab.label, hint: s.hint };
        return score === null ? [] : [{ score, hit }];
      });
      const own = rank(typed, tab.label, tab.keywords, `${tab.hint} ${group.header}`);
      if (own !== null && (own === 0 || sections.length === 0)) {
        const hit = {
          tab: tab.id,
          section: null,
          name: tab.label,
          page: group.header,
          hint: tab.hint,
        };
        found.push({ score: own, hit });
      }
      found.push(...sections);
    }
  }
  return found.sort((a, b) => a.score - b.score).map((f) => f.hit);
}
