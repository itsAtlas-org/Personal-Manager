// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The single source of truth for the Settings surface: every tab, the group it sits in, its rail
// icon, and its in-rail sub-nav sections. `SettingsView` renders the rail straight from this — add a
// tab or a section here and the rail, grouping, icons, and scroll-spy sub-nav all follow.
//
// The rail has five headings (look and feel, AI, connections, safety, advanced) and each tab is a page
// under one. A tab's label is also how the rest of PM, Rust's messages included, sends people to it
// ("Settings → Connectors"), so renaming one is a search through both.
//
// Adding a TAB:      append a `SettingsTabDef` to the right group, add an icon in `tabIcons.tsx`, and
//                    render its component behind `{tab === "<id>" && …}` in `SettingsView`.
// Adding a SECTION:  add a `{ id, label }` here AND put that same `id` on the section's element in the
//                    tab component as `id="<id>" data-settings-section`. The two must match — that id
//                    is the scroll-spy anchor and the click-to-scroll target. Sections whose content
//                    is a whole self-contained component are wrapped in a bare
//                    `<div id data-settings-section>` (a transparent anchor — no box, no spacing).
// A tab with `sections: []` never expands in the rail (its content is one self-contained surface).

import type { ComponentType, SVGProps } from "react";

import { LOCALAI_SECTIONS } from "../localai/sections";
import {
  AccessibilityIcon,
  AiIcon,
  AppsIcon,
  BackupIcon,
  ConnectorsIcon,
  DataIcon,
  DeveloperIcon,
  GeneralIcon,
  LocalAiIcon,
  LookIcon,
  SearchIcon,
  StorageIcon,
} from "./tabIcons";

/** The Connected apps section's anchor id, on the page of that name. */
export const MCP_SECTION_ID = "sec-data-apps";

/** Anchors on the Connectors page: the provider groups, and each provider's Contacts block.
 *  Connectors has no rail sub-nav, so these are only places a deep link lands (People's Import… lands
 *  on Google Contacts, or on the Google group while its sign-in isn't set up; on Apple Contacts for
 *  Apple). Microsoft has its group's ready for the day it has a contacts connector. */
export const CONNECTOR_ANCHORS = {
  google: "sec-connectors-google",
  googleContacts: "sec-connectors-contacts",
  microsoft: "sec-connectors-microsoft",
  apple: "sec-connectors-apple",
  appleContacts: "sec-connectors-apple-contacts",
} as const;

export type SettingsTab =
  | "look"
  | "accessibility"
  | "general"
  | "ai"
  | "localai"
  | "search"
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
}

export interface SettingsTabDef {
  id: SettingsTab;
  label: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** In-rail sub-nav. Empty = the tab doesn't expand (single self-contained surface). */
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
        sections: [
          { id: "sec-general-appearance", label: "Look and colours" },
          { id: "sec-look-type", label: "Font and size" },
          { id: "sec-look-level", label: "How much shows" },
          { id: "sec-look-motion", label: "Corners and motion" },
        ],
      },
      {
        id: "accessibility",
        label: "Accessibility",
        Icon: AccessibilityIcon,
        sections: [
          { id: "sec-a11y-text", label: "Text size" },
          { id: "sec-a11y-contrast", label: "Contrast" },
          { id: "sec-a11y-density", label: "Density" },
          { id: "sec-a11y-motion", label: "Motion" },
          { id: "sec-a11y-font", label: "Legible font" },
          { id: "sec-a11y-color", label: "Colour" },
          { id: "sec-a11y-keys", label: "Keyboard" },
        ],
      },
      {
        id: "general",
        label: "General",
        Icon: GeneralIcon,
        sections: [
          { id: "sec-general-focus", label: "Focus" },
          { id: "sec-general-open", label: "Open from anywhere" },
          { id: "sec-general-timezone", label: "Time zone" },
          { id: "sec-general-help", label: "Help mode" },
          { id: "sec-general-setup", label: "Run setup again" },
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
        sections: [
          { id: "sec-ai-keys", label: "API keys" },
          { id: "sec-ai-direct", label: "Your own keys" },
          { id: "sec-ai-models", label: "Models" },
          { id: "sec-ai-review", label: "Filing suggestions" },
          { id: "sec-ai-memory", label: "Import AI memory" },
          { id: "sec-ai-usage", label: "Usage & cost" },
        ],
      },
      {
        id: "localai",
        label: "Local AI",
        Icon: LocalAiIcon,
        // From the tab's own list, so the rail, the tab's order and the copy that names a section
        // can't drift apart. Add or rename a Local AI section there, not here.
        sections: LOCALAI_SECTIONS.map(({ id, label }) => ({ id, label })),
      },
      {
        id: "search",
        label: "Search",
        Icon: SearchIcon,
        sections: [
          { id: "sec-search-files", label: "Your files" },
          { id: "sec-search-web", label: "Web search" },
        ],
      },
    ],
  },
  {
    header: "Connections",
    tabs: [
      { id: "connectors", label: "Connectors", Icon: ConnectorsIcon, sections: [] },
      {
        id: "apps",
        label: "Connected apps",
        Icon: AppsIcon,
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
        sections: [
          { id: "sec-data-applock", label: "App lock" },
          // Data and Vault merged into one section (#712) — the split was the incident. The id
          // is the surviving one of the two, deliberately: changing it breaks the in-rail
          // sub-nav and `scrollToSection` then silently no-ops.
          { id: "sec-data-data", label: "Your data" },
          { id: "sec-data-remove", label: "Remove data" },
          { id: "sec-data-license", label: "License" },
        ],
      },
      { id: "backup", label: "Backup", Icon: BackupIcon, sections: [] },
      { id: "storage", label: "Storage", Icon: StorageIcon, sections: [] },
    ],
  },
  {
    header: "Advanced",
    tabs: [
      {
        id: "developer",
        label: "Developer",
        Icon: DeveloperIcon,
        sections: [
          { id: "sec-dev-mode", label: "Developer mode" },
          { id: "sec-dev-api", label: "API version" },
          { id: "sec-dev-endpoints", label: "Endpoints" },
          { id: "sec-dev-limits", label: "Limits" },
          { id: "sec-dev-running", label: "Running now" },
          { id: "sec-dev-testmods", label: "Load a test mod" },
          { id: "sec-dev-testkeys", label: "Test keys" },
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
}

/** Whether a tab is on the rail with these features. */
export function tabShown(id: SettingsTab, features: SettingsFeatures): boolean {
  if (id === "localai") return features.localAi;
  if (id === "apps") return features.apps;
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

/** The sub-nav sections for a tab (empty if it doesn't expand). */
export function sectionsFor(id: SettingsTab): readonly SettingsSectionDef[] {
  return SETTINGS_TABS.find((t) => t.id === id)?.sections ?? [];
}
