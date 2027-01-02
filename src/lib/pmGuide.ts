// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the assistant is told about PM itself (#1478): every help text and every section of Settings, each
// with the way there. It is written nowhere: it is put together from the help registry, the tabs and the
// settings list the app is drawn with, at the moment somebody asks, so it can't say what an older PM did.
// The page has them and Rust doesn't, so it goes along with the question, and `assistant/about_pm.rs` picks
// the few parts that fit it.
//
// A help entry says what something does and not where it is, so its place is here, by the beginning of its
// id. `pmGuide.test.ts` fails for an entry that has none. Loaded when a question needs it (`FocusBox`), and
// not with the small briefing window.

import {
  CONNECTOR_ANCHORS,
  MCP_SECTION_ID,
  sectionThere,
  SETTINGS_TABS,
  type SettingsTab,
} from "../components/settings/registry";
import type { Depth } from "../theme";
import { readConnectorGrouping, type ConnectorGrouping } from "./connectorGrouping";
import { HELP } from "./help";
import { HELP_WORDS } from "./helpWords";
import { moreLanguages } from "./moreLanguages";
import { CORE_NAV, readNavPlacement, resolveNav, type CoreView } from "./nav";
import type { PmGuide, PmGuidePart } from "./types";
import { say } from "../kit/lib/words";

/** `tab/<view>`, `settings/<page>` or `settings/<page>/<section>`: what a link to a part of PM opens. */
export type PlaceId = string;

export type Place =
  { kind: "tab"; view: CoreView } | { kind: "settings"; tab: SettingsTab; section: string | null };

/** Local AI was a page until it became part of AI & Models, and the own keys a section until they stood
 *  with the others; an older answer may still link to either. */
function moved(page: string | undefined, section: string | undefined) {
  if (page !== "localai" && !(page === "ai" && section === "sec-ai-direct")) return [page, section];
  const own = section === "sec-localai-power" || section === "sec-localai-lifecycle";
  if (own) return ["ai", section];
  if (section === "sec-ai-direct") return ["ai", "sec-ai-keys"];
  if (section === "sec-localai-roles") return ["ai", "sec-ai-models"];
  if (section === "sec-localai-models" || section === "sec-localai-downloaded")
    return ["ai", "sec-ai-local-models"];
  return ["ai", "sec-ai-computer"];
}

/** The place an id stands for, or null when PM has no such place. */
export function readPlace(id: PlaceId): Place | null {
  const [kind, pageId, sectionId, ...more] = id.split("/");
  if (more.length > 0) return null;
  const [first, section] = moved(pageId, sectionId);
  if (kind === "tab") {
    // Review was a tab until it became a view of Documents; an older answer may still link to it.
    const view = first === "review" ? "documents" : first;
    const entry = section === undefined ? CORE_NAV.find((e) => e.id === view) : undefined;
    return entry ? { kind, view: entry.id as CoreView } : null;
  }
  const page = kind === "settings" ? SETTINGS_TABS.find((t) => t.id === first) : undefined;
  if (!page) return null;
  if (section === undefined) return { kind: "settings", tab: page.id, section: null };
  return page.sections.some((s) => s.id === section)
    ? { kind: "settings", tab: page.id, section }
    : null;
}

/** The way to a place, in the words on the screen. */
export function wayTo(id: PlaceId): string | null {
  const place = readPlace(id);
  if (!place) return null;
  if (place.kind === "tab")
    return say("{label} tab", { label: CORE_NAV.find((e) => e.id === place.view)?.label });
  const page = SETTINGS_TABS.find((t) => t.id === place.tab);
  const section = page?.sections.find((s) => s.id === place.section);
  return [say("Settings"), page?.label, section?.label].filter(Boolean).join(" → ");
}

const connector = (anchor: string) => `settings/connectors/${anchor}`;

/** Settings › Connectors sorts its rows by company or by kind, and each way has its own sections. The help
 *  entries are placed by company in `PLACES`; this is where they are when it is sorted by kind. */
const BY_KIND: readonly (readonly [begins: string, place: PlaceId])[] = [
  ["settings-contacts", connector(CONNECTOR_ANCHORS.people)],
  ["settings-apple-", connector(CONNECTOR_ANCHORS.people)],
  ["settings-apple-calendar", connector(CONNECTOR_ANCHORS.calendars)],
  ["settings-apple-mail", connector(CONNECTOR_ANCHORS.mail)],
  ["settings-gmail", connector(CONNECTOR_ANCHORS.mail)],
  ["settings-google-health", connector(CONNECTOR_ANCHORS.health)],
  ["settings-health-files", connector(CONNECTOR_ANCHORS.health)],
  ["settings-calendar-google", connector(CONNECTOR_ANCHORS.calendars)],
  ["settings-calendar-editing", connector(CONNECTOR_ANCHORS.calendars)],
  ["settings-calendar-microsoft", connector(CONNECTOR_ANCHORS.calendars)],
  ["settings-outlook-contacts", connector(CONNECTOR_ANCHORS.people)],
  ["settings-outlook-mail", connector(CONNECTOR_ANCHORS.mail)],
  ["settings-server-mail", connector(CONNECTOR_ANCHORS.mail)],
  ["settings-drive", connector(CONNECTOR_ANCHORS.files)],
  ["settings-onedrive", connector(CONNECTOR_ANCHORS.files)],
  ["settings-icloud-drive", connector(CONNECTOR_ANCHORS.files)],
  ["settings-local-", connector(CONNECTOR_ANCHORS.files)],
  ["connectors-google-", connector(CONNECTOR_ANCHORS.signIns)],
  ["connectors-everything", connector(CONNECTOR_ANCHORS.signIns)],
  ["connectors-microsoft-", connector(CONNECTOR_ANCHORS.signIns)],
  ["connectors-ics", connector(CONNECTOR_ANCHORS.calendars)],
];

/** Where each help entry's subject is, by the beginning of its id: the longest that fits counts. An empty
 *  place is something with no address of its own, such as the sidebar. */
const PLACES: readonly (readonly [begins: string, place: PlaceId])[] = [
  ["assistant-", "settings/assistant"],
  ["assistant-switches", "settings/assistant/sec-assistant-may"],
  ["assistant-health", "settings/assistant/sec-assistant-may"],
  ["assistant-waiting", "settings/assistant/sec-assistant-waiting"],
  ["assistant-log", "settings/assistant/sec-assistant-log"],
  ["assistant-apps", "settings/assistant/sec-assistant-apps"],
  ["assistant-watching", "settings/assistant/sec-assistant-watching"],
  ["assistant-plan", "settings/assistant/sec-assistant-plan"],
  ["assistant-reads", "settings/assistant/sec-assistant-reads"],
  ["chats-may-see", "settings/assistant/sec-assistant-chats"],
  ["nav-mod-tab", "tab/mods"],
  ["mod-", "tab/mods"],
  ["mods-", "tab/mods"],
  ["map-data", "settings/storage/sec-storage-builtin"],
  ["people-", "tab/people"],
  ["person-", "tab/people"],
  ["documents-", "tab/documents"],
  ["document-", "tab/documents"],
  ["review-", "tab/documents"],
  ["teach-", "tab/teach"],
  ["conversations-list", "tab/chat"],
  ["chat-", "tab/chat"],
  ["context-meter", "tab/chat"],
  ["calendar-", "tab/calendar"],
  ["meetings-", "tab/meetings"],
  // In the meeting's document, which is there without the Meetings mod too.
  ["meeting-names", "tab/documents"],
  ["track-rows", "tab/documents"],
  ["mail-", "tab/mail"],
  ["mood-", "tab/moods"],
  ["zone-travel", "tab/calendar"],
  ["focus-", "tab/focus"],
  ["event-reminders", "tab/focus"],
  ["adds-up", "tab/focus"],
  ["project-", "tab/focus"],
  ["task-", "tab/focus"],
  ["dev-", "tab/dev"],
  ["sidebar-", ""],
  ["panel-reopen", ""],
  ["command-palette", ""],

  ["settings-contacts", connector(CONNECTOR_ANCHORS.google)],
  ["settings-apple-", connector(CONNECTOR_ANCHORS.apple)],
  ["settings-icloud-drive", connector(CONNECTOR_ANCHORS.apple)],
  ["settings-gmail", connector(CONNECTOR_ANCHORS.google)],
  ["settings-google-health", connector(CONNECTOR_ANCHORS.google)],
  ["settings-health-files", connector(CONNECTOR_ANCHORS.healthFiles)],
  ["settings-calendar-google", connector(CONNECTOR_ANCHORS.google)],
  ["settings-calendar-editing", connector(CONNECTOR_ANCHORS.google)],
  ["settings-outlook-", connector(CONNECTOR_ANCHORS.microsoft)],
  ["settings-calendar-microsoft", connector(CONNECTOR_ANCHORS.microsoft)],
  ["settings-server-mail", connector(CONNECTOR_ANCHORS.otherMail)],
  ["settings-drive", connector(CONNECTOR_ANCHORS.google)],
  ["settings-onedrive", connector(CONNECTOR_ANCHORS.microsoft)],
  ["settings-local-", connector(CONNECTOR_ANCHORS.device)],
  ["settings-indexing-speed", connector(CONNECTOR_ANCHORS.speed)],
  ["settings-connectors", "settings/connectors"],
  ["connectors-google-", connector(CONNECTOR_ANCHORS.google)],
  ["connectors-everything", connector(CONNECTOR_ANCHORS.google)],
  ["connectors-microsoft-", connector(CONNECTOR_ANCHORS.microsoft)],
  ["connectors-ics", connector(CONNECTOR_ANCHORS.links)],

  ["settings-sidebar-placement", "settings/general/sec-general-nav"],
  ["settings-calendar-open-on", "settings/general/sec-general-nav"],
  ["settings-calendar-swipe-days", "settings/general/sec-general-nav"],
  ["settings-mods-notice", "settings/general/sec-general-nav"],
  ["settings-briefing-", "settings/general/sec-general-focus"],
  ["settings-tray-icon", "settings/general/sec-general-focus"],
  ["settings-focus", "settings/general/sec-general-focus"],
  ["settings-open-anywhere", "settings/general/sec-general-open"],
  ["settings-language", "settings/general/sec-general-language"],
  ["settings-timezone", "settings/general/sec-general-timezone"],
  ["settings-region", "settings/general/sec-general-region"],
  ["settings-help-mode", "settings/general/sec-general-help"],
  ["settings-alpha-releases", "settings/general/sec-general-updates"],

  ["settings-appearance", "settings/look/sec-general-appearance"],
  ["settings-models-footer", "settings/look/sec-look-level"],
  ["settings-power", "settings/power"],
  ["settings-a11y-text", "settings/accessibility/sec-a11y-text"],
  ["settings-a11y-contrast", "settings/accessibility/sec-a11y-contrast"],
  ["settings-a11y-density", "settings/accessibility/sec-a11y-density"],
  ["settings-a11y-motion", "settings/accessibility/sec-a11y-motion"],
  ["settings-a11y-font", "settings/accessibility/sec-a11y-font"],
  ["settings-a11y-color", "settings/accessibility/sec-a11y-color"],
  ["settings-a11y-keys", "settings/accessibility/sec-a11y-keys"],

  ["settings-api-key", "settings/ai/sec-ai-keys"],
  ["settings-background-key", "settings/ai/sec-ai-keys"],
  ["settings-direct-keys", "settings/ai/sec-ai-keys"],
  ["settings-anthropic-key", "settings/ai/sec-ai-keys"],
  ["settings-gemini-", "settings/ai/sec-ai-keys"],
  ["settings-openai-key", "settings/ai/sec-ai-keys"],
  ["settings-role-", "settings/ai/sec-ai-models"],
  ["settings-chat-models", "settings/ai/sec-ai-models"],
  ["settings-background-models", "settings/ai/sec-ai-models"],
  ["settings-assistant-models", "settings/ai/sec-ai-models"],
  ["settings-usage-", "settings/ai/sec-ai-usage"],
  ["settings-daily-limit", "settings/ai/sec-ai-usage"],
  ["settings-file-choices", "settings/search/sec-search-files"],
  ["settings-web-search", "settings/search/sec-search-web"],

  ["settings-localai-start", "settings/ai/sec-ai-computer"],
  ["settings-localai-endpoint", "settings/ai/sec-ai-computer"],
  ["settings-localai-roles", "settings/ai/sec-ai-models"],
  ["settings-localai-power", "settings/ai/sec-localai-power"],
  ["settings-localai-lifecycle", "settings/ai/sec-localai-lifecycle"],
  ["settings-localai-models", "settings/ai/sec-ai-local-models"],
  ["settings-localai-downloaded", "settings/ai/sec-ai-local-models"],
  ["settings-localai-machine", "settings/ai/sec-ai-computer"],
  ["settings-localai-pick", "settings/ai/sec-ai-models"],
  // The switch itself.
  ["settings-localai-", "settings/ai/sec-ai-computer"],

  ["settings-voice-by", "settings/voice/sec-voice-by"],
  ["settings-voice-key", "settings/voice/sec-voice-by"],
  ["settings-voice-own", "settings/voice/sec-voice-own"],
  ["settings-voice-tidy", "settings/voice/sec-voice-tidy"],
  ["settings-voice-aloud", "settings/voice/sec-voice-aloud"],
  ["settings-voice-model", "settings/voice/sec-voice-by"],
  ["settings-voice-try", "settings/voice/sec-voice-by"],

  ["settings-connected-apps", "settings/apps"],
  ["settings-safety", "settings/data/sec-data-safety"],
  ["settings-app-lock", "settings/data/sec-data-applock"],
  ["settings-data", "settings/data/sec-data-data"],
  ["settings-vault", "settings/data/sec-data-data"],
  ["settings-remove-data", "settings/data/sec-data-remove"],
  ["settings-record", "settings/data/sec-data-record"],
  ["settings-license", "settings/data/sec-data-license"],
  ["settings-backup-folder", "settings/backup/sec-backup-places"],
  ["settings-backup-mod-data", "settings/backup/sec-backup-mods"],
  ["settings-backup-copies", "settings/backup/sec-backup-copies"],
  ["settings-backup", "settings/backup"],
  ["settings-storage-mods", "settings/storage/sec-storage-mods"],
  ["settings-storage-old-vaults", "settings/storage/sec-storage-old"],
  ["settings-storage-", "settings/storage/sec-storage-builtin"],
  ["settings-storage", "settings/storage"],
  ["settings-developer-languages", "settings/developer/sec-dev-languages"],
  ["settings-developer-api", "settings/developer/sec-dev-api"],
  ["settings-developer-endpoints", "settings/developer/sec-dev-endpoints"],
  ["settings-developer-limits", "settings/developer/sec-dev-limits"],
  ["settings-developer-running", "settings/developer/sec-dev-running"],
  ["settings-developer-testmods", "settings/developer/sec-dev-testmods"],
  ["settings-developer-testkeys", "settings/developer/sec-dev-testkeys"],
  ["settings-developer", "settings/developer/sec-dev-mode"],
];

/** Where a help entry's subject is: a place, "" for one without an address, null when nobody has said. */
export function placeOfHelp(id: string, by: ConnectorGrouping = "company"): PlaceId | null {
  const tab = id.startsWith("nav-") ? `tab/${id.slice("nav-".length)}` : null;
  if (tab && readPlace(tab)) return tab;
  const longest = (places: typeof PLACES) =>
    places
      .filter(([begins]) => id.startsWith(begins))
      .sort((a, b) => b[0].length - a[0].length)[0]?.[1];
  return (by === "kind" ? longest(BY_KIND) : undefined) ?? longest(PLACES) ?? null;
}

/** What only helps somebody who is testing PM. */
const FOR_DEVELOPERS = /^(dev-|nav-dev$|assistant-try$)/;
/** The help of a section that is only there while languages are being tested. */
const FOR_LANGUAGES = "settings-language";

function fromHelp(devMode: boolean, by: ConnectorGrouping): PmGuidePart[] {
  return Object.entries(HELP)
    .filter(([id]) => devMode || !FOR_DEVELOPERS.test(id))
    .filter(([id]) => id !== FOR_LANGUAGES || moreLanguages())
    .map(([id, { title, body }]) => {
      const place = placeOfHelp(id, by) || null;
      const words = HELP_WORDS[id] ?? "";
      return { name: title, text: body, words, place, way: place && wayTo(place) };
    });
}

function fromSettings(by: ConnectorGrouping): PmGuidePart[] {
  const features = { connectorsBy: by, languages: moreLanguages() };
  return SETTINGS_TABS.flatMap((tab) => {
    const page = `settings/${tab.id}`;
    // Its only section would be the page itself.
    const parts =
      tab.id === "apps"
        ? [{ ...tab, id: "" }]
        : tab.sections.filter((s) => sectionThere(s, features));
    return parts.map(({ id, label, hint, keywords }) => {
      const place = id && id !== MCP_SECTION_ID ? `${page}/${id}` : page;
      return { name: label, text: hint, words: keywords, place, way: wayTo(place) };
    });
  });
}

/** Everything PM can say about itself, for one question. */
export function pmGuide(depth: Depth, devMode = false): PmGuide {
  const nav = resolveNav(CORE_NAV, readNavPlacement(depth), { depth, devMode });
  const by = readConnectorGrouping();
  return {
    parts: [...fromSettings(by), ...fromHelp(devMode, by)],
    tabs: nav.shown.map((e) => e.label),
    hidden_tabs: [...nav.hidden, ...nav.dormant].map((e) => e.label),
    settings: SETTINGS_TABS.map((t) => t.label),
  };
}
