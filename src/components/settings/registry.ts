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
  LeafIcon,
  PhoneIcon,
  LookIcon,
  SearchIcon,
  StorageIcon,
  VoiceIcon,
} from "./tabIcons";
import { say, sayToFind } from "../../kit/lib/words";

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
  googleHealth: "sec-connectors-google-health",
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
  healthFiles: "sec-connectors-health-files",
  health: "sec-connectors-health",
  signIns: "sec-connectors-sign-ins",
  /** The iCloud mailboxes, only there when the page is sorted by kind. */
  appleMail: "sec-connectors-apple-mail",
  speed: "sec-connectors-speed",
} as const;

export type SettingsTab =
  | "look"
  | "accessibility"
  | "power"
  | "general"
  | "ai"
  | "assistant"
  | "search"
  | "voice"
  | "connectors"
  | "apps"
  | "devices"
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
  /** There only while the languages PM is being translated into can be chosen (`lib/moreLanguages.ts`). */
  withMoreLanguages?: true;
  /** There only while Local AI is on. */
  withLocalAi?: true;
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
    header: say("Look and feel"),
    tabs: [
      {
        id: "general",
        label: say("General"),
        Icon: GeneralIcon,
        hint: say("Focus, opening PM, time zone, region format, help and setup"),
        keywords: "preferences",
        sections: [
          {
            id: "sec-general-language",
            label: say("Language"),
            hint: say("The language PM is shown in"),
            withMoreLanguages: true,
            keywords:
              "language english german deutsch hindi हिन्दी chinese 中文 简体中文 sprache 语言 भाषा translate translation",
          },
          {
            id: "sec-general-focus",
            label: say("Focus"),
            hint: say("Where the daily briefing shows"),
            keywords: sayToFind(
              "briefing floating sidebar always on top tray menu bar icon dashboard today",
            ),
          },
          {
            id: "sec-general-open",
            label: say("Open from anywhere"),
            hint: say("A keyboard shortcut that opens PM"),
            keywords: sayToFind("hotkey shortcut global key copilot quick open desktop"),
          },
          {
            id: "sec-general-nav",
            label: say("Sidebar and calendar"),
            hint: say("Sidebar tabs and how the calendar opens"),
            keywords: sayToFind(
              "tabs pin hide order navigation calendar swipe scroll arrow keys days opens where you left it mods notice",
            ),
          },
          {
            id: "sec-general-timezone",
            label: say("Time zone"),
            hint: say("Which day counts as today"),
            keywords: sayToFind("timezone time zone travel location clock region today"),
          },
          {
            id: "sec-general-region",
            label: say("Region format"),
            hint: say("How times, numbers and money are written"),
            keywords: sayToFind(
              "region format locale clock 12 24 hour am pm british american german european french swiss indian chinese lakh uk us numbers money currency month weekday names",
            ),
          },
          {
            id: "sec-general-help",
            label: say("Help mode"),
            hint: say("Hover to see what things do"),
            keywords: sayToFind("help explain tips tooltips hints"),
          },
          {
            id: "sec-general-setup",
            label: say("Run setup again"),
            hint: say("The setup steps again, or every setting in turn"),
            keywords: sayToFind(
              "onboarding setup wizard first run start again tour welcome all settings",
            ),
          },
        ],
      },
      {
        id: "look",
        label: say("Look"),
        Icon: LookIcon,
        hint: say("Looks, colours, font, corners and motion"),
        keywords: sayToFind("appearance theme style system design"),
        sections: [
          {
            id: "sec-general-appearance",
            label: say("Look and colours"),
            hint: say("The seven looks, colour schemes, light or dark"),
            keywords: sayToFind(
              "appearance theme style system mode dark light night day sunrise sunset location accent colour color scheme daybook front strip skylight plain poster margin dots dotted background grid spacing size",
            ),
          },
          {
            id: "sec-look-type",
            label: say("Font and size"),
            hint: say("The typeface and how big the text is"),
            keywords: sayToFind(
              "font typeface serif mono atkinson text size bigger smaller zoom scale appearance",
            ),
          },
          {
            id: "sec-look-level",
            label: say("How much shows"),
            hint: say(
              "Glance, Day or Everything, and a switch for the AI models shown in the sidebar",
            ),
            keywords: sayToFind(
              "depth detail level min standard power glance day everything show hide ai models in use sidebar footer density",
            ),
          },
          {
            id: "sec-look-motion",
            label: say("Corners and motion"),
            hint: say("Square or round, and how much moves"),
            keywords: sayToFind(
              "corners rounded square soft animation animations motion calm transitions click ripple ripples cursor pointer light glow lighting",
            ),
          },
          {
            id: "sec-look-settings",
            label: say("Settings layout"),
            hint: say("One section at a time, or a board"),
            keywords: sayToFind("settings layout board side submenu panels menu columns"),
          },
        ],
      },
      {
        id: "accessibility",
        label: say("Accessibility"),
        Icon: AccessibilityIcon,
        hint: say("Text, contrast, touch targets, motion and keys"),
        keywords: sayToFind("a11y disability vision"),
        sections: [
          {
            id: "sec-a11y-text",
            label: say("Text size"),
            hint: say("Make all the text bigger or smaller"),
            keywords: sayToFind("font size zoom scale large small bigger reading"),
          },
          {
            id: "sec-a11y-contrast",
            label: say("Contrast"),
            hint: say("Stronger text and edges"),
            keywords: sayToFind("high contrast aaa readability faint bright"),
          },
          {
            id: "sec-a11y-density",
            label: say("Density"),
            hint: say("Larger buttons and touch targets"),
            keywords: sayToFind(
              "touch targets click size comfortable touchscreen spacing controls",
            ),
          },
          {
            id: "sec-a11y-motion",
            label: say("Motion"),
            hint: say("Turn animations down or off"),
            keywords: sayToFind("reduce motion animation animations transitions calm"),
          },
          {
            id: "sec-a11y-font",
            label: say("Legible font"),
            hint: say("Use Atkinson Hyperlegible"),
            keywords: sayToFind("font atkinson hyperlegible dyslexia readable typeface"),
          },
          {
            id: "sec-a11y-color",
            label: say("Colour"),
            hint: say("A colour-blind-safe palette"),
            keywords: sayToFind("color colour blind blindness okabe palette status"),
          },
          {
            id: "sec-a11y-keys",
            label: say("Keyboard"),
            hint: say("Single-key shortcuts"),
            keywords: sayToFind("keyboard shortcuts keys hotkeys speech input"),
          },
        ],
      },
      {
        id: "power",
        label: say("Power"),
        Icon: LeafIcon,
        hint: say("Power saving, and what PM does on battery"),
        keywords: sayToFind("battery power saver saving laptop energy unplugged low eco"),
        sections: [
          {
            id: "sec-power-saving",
            label: say("Power saving"),
            hint: say("Now, or by itself when you unplug"),
            keywords: sayToFind(
              "battery saver power saving mode laptop energy unplug plug charge automatic low eco",
            ),
          },
          {
            id: "sec-power-what",
            label: say("What it saves on"),
            hint: say("Files, checks, the model, backups, motion and light"),
            keywords: sayToFind(
              "battery saving indexing sync updates mail calendar model backup animations motion light effects",
            ),
          },
          {
            id: "sec-power-models",
            label: say("Models on battery"),
            hint: say("Move to the cloud when you unplug"),
            keywords: sayToFind("battery local model cloud switch unplug gpu"),
            withLocalAi: true,
          },
          {
            id: "sec-power-more",
            label: say("Also uses power"),
            hint: say("Settings on other pages that cost power"),
            keywords: sayToFind("battery indexing speed motion model memory backups"),
          },
        ],
      },
    ],
  },
  {
    header: say("AI"),
    tabs: [
      {
        id: "ai",
        label: say("AI & Models"),
        Icon: AiIcon,
        hint: say("Keys, this computer, models and what they cost"),
        keywords: sayToFind("llm assistant openrouter anthropic claude gemini openai local ollama"),
        sections: [
          {
            id: "sec-ai-keys",
            label: say("Your keys"),
            hint: say("OpenRouter, Anthropic, OpenAI and Google"),
            keywords: sayToFind(
              "api key openrouter anthropic claude gemini google openai gpt direct provider sign in account token credentials",
            ),
          },
          {
            id: "sec-ai-computer",
            label: say("This computer"),
            hint: say("Run models here with Ollama or another program"),
            keywords: sayToFind(
              "local ai offline private ollama lm studio llama start set up status server endpoint address url port hardware gpu ram processor specs speed",
            ),
          },
          {
            id: "sec-ai-models",
            label: say("Which model does what"),
            hint: say("For chat, background work and the assistant"),
            keywords: sayToFind(
              "model models roles assign chat background assistant cloud local fallback switch list free",
            ),
          },
          {
            id: "sec-localai-power",
            label: say("On battery"),
            hint: say("Move to the cloud when you unplug"),
            keywords: sayToFind("battery power laptop energy unplug plug"),
            withLocalAi: true,
          },
          {
            id: "sec-ai-local-models",
            label: say("Models on this computer"),
            hint: say("The ones you have and the ones you can get"),
            keywords: sayToFind(
              "models download install catalogue downloaded installed delete disk",
            ),
            withLocalAi: true,
          },
          {
            id: "sec-localai-lifecycle",
            label: say("Model memory"),
            hint: say("When a model is loaded and released"),
            keywords: sayToFind("memory ram vram unload release tray idle"),
            withLocalAi: true,
          },
          {
            id: "sec-ai-review",
            label: say("Filing suggestions"),
            hint: say("Suggested places for your documents"),
            keywords: sayToFind("review filing tags projects suggestions automatic"),
          },
          {
            id: "sec-ai-memory",
            label: say("Import AI memory"),
            hint: say("Bring memory over from another assistant"),
            keywords: sayToFind("import memory chatgpt claude preferences teach"),
          },
          {
            id: "sec-ai-usage",
            label: say("Usage & cost"),
            hint: say("What you have spent"),
            keywords: sayToFind("usage cost spend money price tokens limit budget daily"),
          },
        ],
      },
      {
        id: "assistant",
        label: say("Assistant"),
        Icon: AssistantIcon,
        hint: say("What it may do, what it reads and what it changed"),
        keywords: sayToFind("assistant agent focus tab on off"),
        sections: [
          {
            id: "sec-assistant-may",
            label: say("What it may do"),
            hint: say("On or off, contacts, health, small changes and its model"),
            keywords: sayToFind(
              "assistant on off switch contacts health ask first just do it permission texting answers focus model",
            ),
          },
          {
            id: "sec-assistant-waiting",
            label: say("Waiting for your yes"),
            hint: say("Changes it or an app suggests"),
            keywords: sayToFind("suggestions suggested changes approve yes no apps claude code"),
          },
          {
            id: "sec-assistant-plan",
            label: say("Daily plan"),
            hint: say("When it plans your day, and what that may cost"),
            keywords: sayToFind("plan my day morning hour briefing limit cost dollars"),
          },
          {
            id: "sec-assistant-log",
            label: say("What it changed"),
            hint: say("Every change, with Undo"),
            keywords: sayToFind("undo log history changes changed tasks"),
          },
          {
            id: "sec-assistant-apps",
            label: say("What apps asked it"),
            hint: say("Questions from other apps, and the answers"),
            keywords: sayToFind("asked questions answers claude code"),
          },
          {
            id: "sec-assistant-watching",
            label: say("Watching"),
            hint: say("Documents it reads for what is new"),
            keywords: sayToFind("watch watched documents folders new entries"),
          },
          {
            id: "sec-assistant-chats",
            label: say("What chats can see"),
            hint: say("Ask, always or never, for each kind of data"),
            keywords: sayToFind(
              "chat access allow permission pm data calendar tasks files contacts privacy",
            ),
          },
          {
            id: "sec-assistant-reads",
            label: say("What the assistant reads"),
            hint: say("Everything it takes from PM, line by line"),
            keywords: sayToFind("reads exact text sources privacy tokens"),
          },
          {
            id: "sec-assistant-try",
            label: say("Try the changes"),
            hint: say("Developer mode only"),
            keywords: sayToFind("developer try test suggest"),
          },
        ],
      },
      {
        id: "search",
        label: say("Search"),
        Icon: SearchIcon,
        hint: say("Searching your files and the web"),
        keywords: "find",
        sections: [
          {
            id: "sec-search-files",
            label: say("Your files"),
            hint: say(
              "Search language, scanned PDFs, Google Sheets, and what PM keeps of your files",
            ),
            keywords: sayToFind(
              "search language english multilingual embeddings rerank reindex index files scan scanned pdf ocr google sheets rows keep words text copy connected privacy",
            ),
          },
          {
            id: "sec-search-web",
            label: say("Web search"),
            hint: say("Let chat search the web"),
            keywords: sayToFind("web internet brave search key online"),
          },
        ],
      },
      {
        id: "voice",
        label: say("Voice"),
        Icon: VoiceIcon,
        hint: say("What you say, and how PM speaks"),
        keywords: sayToFind("speech dictation dictate microphone talk speak transcribe"),
        sections: [
          {
            id: "sec-voice-by",
            label: say("Who writes down what you say"),
            hint: say("This computer, OpenRouter, OpenAI or ElevenLabs"),
            keywords: sayToFind(
              "cloud private local openrouter openai elevenlabs scribe key language speech model download nemotron nvidia x-asr chinese german hindi offline remove test speed slow",
            ),
          },
          {
            id: "sec-voice-aloud",
            label: say("PM’s voice"),
            hint: say("The assistant answers aloud, here or through a company"),
            keywords: sayToFind(
              "talk live conversation speak read aloud answer hear sound voice woman man speed fast slow headphones interrupt supertonic kokoro openrouter elevenlabs text to speech tts",
            ),
          },
          {
            id: "sec-voice-tidy",
            label: say("Tidy up what you said"),
            hint: say("No “um”s, and mended sentences"),
            keywords: sayToFind(
              "clean filler words punctuation grammar um background model rewrite",
            ),
          },
        ],
      },
    ],
  },
  {
    header: say("Connections"),
    tabs: [
      {
        id: "connectors",
        label: say("Connectors"),
        Icon: ConnectorsIcon,
        hint: say("Calendars, drives, contacts and folders"),
        keywords: sayToFind("gmail email account accounts sync import link sign in"),
        sections: [
          {
            id: CONNECTOR_ANCHORS.google,
            label: "Google",
            hint: say("Calendar, Contacts, Drive, Gmail and Health"),
            keywords: sayToFind(
              "google gmail mail email inbox calendar drive sheets docs contacts health fit fitbit steps sleep account sign in link sync",
            ),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.microsoft,
            label: "Microsoft",
            hint: say("Calendar, Contacts, OneDrive and Mail"),
            keywords: sayToFind(
              "microsoft outlook hotmail live office 365 mail email inbox onedrive calendar contacts people account sign in link sync",
            ),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.apple,
            label: "Apple (iCloud)",
            hint: say("Calendar, Contacts, Mail and iCloud Drive"),
            keywords: sayToFind(
              "apple icloud drive files calendar contacts mail email inbox app password account link sync",
            ),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.otherMail,
            label: say("Other email"),
            hint: say("Yahoo, Fastmail, work, school or your own domain"),
            keywords: sayToFind(
              "mail email inbox imap server password yahoo aol fastmail gmx web.de zoho work school university domain account link sync",
            ),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.healthFiles,
            label: say("Health files"),
            hint: say("From Strava, Whoop, Fitbit and Google Fit"),
            keywords: sayToFind(
              "health strava whoop fitbit google fit takeout export import file zip csv steps sleep workouts",
            ),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.device,
            label: say("Folders on this computer"),
            hint: say("Files in the folders you choose"),
            keywords: sayToFind("folder folders local files device import"),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.links,
            label: say("Calendar subscriptions"),
            hint: say("Any calendar by its private link"),
            keywords: sayToFind("ics ical subscription feed calendar link"),
            by: "company",
          },
          {
            id: CONNECTOR_ANCHORS.calendars,
            label: say("Calendar"),
            hint: say("Google, Outlook, iCloud and calendar links"),
            keywords: sayToFind(
              "calendar events google microsoft outlook apple icloud ics ical subscription subscriptions feed link account sign in sync",
            ),
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.people,
            label: say("Contacts"),
            hint: say("Google, Outlook and iCloud"),
            keywords: sayToFind(
              "contacts people google microsoft outlook apple icloud account sign in link sync",
            ),
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.files,
            label: say("Files and cloud storage"),
            hint: say("Drive, OneDrive, iCloud Drive and folders"),
            keywords: sayToFind(
              "files cloud storage google drive sheets docs microsoft onedrive apple icloud folder folders local device import account sign in sync",
            ),
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.mail,
            label: say("Email"),
            hint: say("Gmail, Outlook, iCloud Mail and others"),
            keywords: sayToFind(
              "mail email inbox google gmail microsoft outlook hotmail live apple icloud imap server yahoo aol fastmail gmx zoho work school university account sign in link sync",
            ),
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.health,
            label: say("Health"),
            hint: say("Google Health, Fitbit, Strava and Whoop"),
            keywords: sayToFind(
              "health google fit fitbit strava whoop steps sleep workouts running weight heart rate watch account sign in link sync",
            ),
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.signIns,
            label: say("Google and Microsoft sign-in"),
            hint: say("The app each one lets PM in through"),
            keywords: sayToFind(
              "google microsoft sign in client id secret credentials project setup set up apple",
            ),
            by: "kind",
          },
          {
            id: CONNECTOR_ANCHORS.speed,
            label: say("Indexing speed"),
            hint: say("Fast, or gentle on this computer"),
            keywords: sayToFind("indexing speed fast gentle slow processor"),
          },
        ],
      },
      {
        id: "apps",
        label: say("Connected apps"),
        Icon: AppsIcon,
        hint: say("Let other apps ask PM"),
        keywords: sayToFind(
          "mcp model context protocol apps integration claude desktop cursor access token revoke pair connect",
        ),
        // The page is left off the rail where PM doesn't offer connected apps (`tabShown`).
        sections: [],
      },
      {
        id: "devices",
        label: say("Devices"),
        Icon: PhoneIcon,
        hint: say("Link PM on your phone with this computer"),
        keywords: sayToFind("phone mobile android link pair sync device qr code computer"),
        sections: [
          {
            id: "sec-devices-linked",
            label: say("Your devices"),
            hint: say("Link a phone, and see how the two are doing"),
            keywords: sayToFind("phone mobile android link pair sync qr code scan remove digits"),
          },
          {
            id: "sec-devices-how",
            label: say("How they connect"),
            hint: say("Names, the long way, and health data"),
            keywords: sayToFind("relay direct network internet name health phone sync"),
          },
          {
            id: "sec-devices-both",
            label: say("Changed on both"),
            hint: say("What stayed, and what it replaced"),
            keywords: sayToFind("conflict clash both versions changed phone sync lost"),
          },
        ],
      },
    ],
  },
  {
    header: say("Safety"),
    tabs: [
      {
        id: "data",
        label: say("Data & Security"),
        Icon: DataIcon,
        hint: say("Your vault, app lock and removing data"),
        keywords: sayToFind("data security privacy safety encryption vault"),
        sections: [
          {
            id: "sec-data-safety",
            label: say("Safety check"),
            hint: say("What stands open on this computer and in PM"),
            keywords: sayToFind(
              "safety check security checkup guard disk encryption bitlocker filevault luks unused apps devices keys signed in accounts",
            ),
          },
          // Data and Vault merged into one section (#712) — the split was the incident. The id
          // is the surviving one of the two, deliberately: changing it breaks the in-rail
          // sub-nav and `scrollToSection` then silently no-ops.
          {
            id: "sec-data-data",
            label: say("Your data"),
            hint: say("Where it is kept, export, wipe and clean up"),
            keywords: sayToFind(
              "data vault passphrase encryption export wipe delete clean up new key folder move share privacy recovery",
            ),
          },
          {
            id: "sec-data-applock",
            label: say("App lock"),
            hint: say("Checks that it’s you before PM opens"),
            keywords: sayToFind(
              "app lock password passphrase pin unlock security privacy fingerprint face howdy polkit",
            ),
          },
          {
            id: "sec-data-record",
            label: say("What PM records"),
            hint: say("Failures, slow moments and what you do"),
            keywords: sayToFind(
              "record log logs errors failures crash slow freeze report bug diagnostics telemetry actions usage activity history",
            ),
          },
          {
            id: "sec-data-remove",
            label: say("Remove data"),
            hint: say("Take PM's data off this computer"),
            keywords: sayToFind("remove uninstall erase delete everything"),
          },
          {
            id: "sec-data-license",
            label: say("Licence"),
            hint: say("The terms PM is under"),
            keywords: sayToFind("license licence agpl open source copyright"),
          },
        ],
      },
      {
        id: "backup",
        label: say("Backup"),
        Icon: BackupIcon,
        hint: say("Back up, restore and schedule"),
        keywords: sayToFind(
          "backup back up restore recover recovery passphrase export file schedule encrypted cloud keep last copy",
        ),
        sections: [
          {
            id: "sec-backup-passphrase",
            label: say("Backup passphrase"),
            hint: say("The passphrase that locks your backups"),
            keywords: sayToFind("passphrase password encrypt recovery"),
          },
          {
            id: "sec-backup-save",
            label: say("Save a backup now"),
            hint: say("Save a backup today"),
            keywords: sayToFind("save export file proton google drive folder"),
          },
          {
            id: "sec-backup-places",
            label: say("Where backups go"),
            hint: say("Cloud drives and folders"),
            keywords: sayToFind("proton google drive folder cloud destination connect keep last"),
          },
          {
            id: "sec-backup-auto",
            label: say("Automatic backups"),
            hint: say("A backup on a schedule"),
            keywords: sayToFind("schedule daily weekly automatic keep last"),
          },
          {
            id: "sec-backup-mods",
            label: say("Mods in your backups"),
            hint: say("Whether what mods saved goes in too"),
            keywords: sayToFind("mods mod data saved include"),
          },
          {
            id: "sec-backup-copies",
            label: say("Copies of cloud files in your backups"),
            hint: say("Whether PM’s copies of cloud files go in too"),
            keywords: sayToFind("copies google drive files size include offline"),
          },
          {
            id: "sec-backup-restore",
            label: say("Restore a backup"),
            hint: say("Bring a backup back"),
            keywords: sayToFind("restore recover import backup file"),
          },
        ],
      },
      {
        id: "storage",
        label: say("Storage"),
        Icon: StorageIcon,
        hint: say("What takes up space"),
        keywords: sayToFind(
          "storage disk space size big delete free up old vaults copies cache mods downloads",
        ),
        sections: [
          {
            id: "sec-storage-builtin",
            label: say("Built in"),
            hint: say("What PM itself takes up"),
            keywords: sayToFind("disk space size database documents models"),
          },
          {
            id: "sec-storage-mods",
            label: say("Mods"),
            hint: say("What each mod takes up"),
            keywords: sayToFind("mods disk space size data"),
          },
          {
            id: "sec-storage-old",
            label: say("Old vaults and copies"),
            hint: say("Leftovers you can clear"),
            keywords: sayToFind("old vaults copies delete free up space"),
          },
        ],
      },
    ],
  },
  {
    header: say("Advanced"),
    tabs: [
      {
        id: "developer",
        label: say("Developer"),
        Icon: DeveloperIcon,
        hint: say("Developer mode and tools for mods"),
        keywords: sayToFind("advanced developer dev mods debug"),
        sections: [
          {
            id: "sec-dev-mode",
            label: say("Developer mode"),
            hint: say("Unsigned mods and developer tools"),
            keywords: sayToFind("developer mode dev tools unsigned mods"),
          },
          {
            id: "sec-dev-languages",
            label: say("More languages"),
            hint: say("Test PM in German, Hindi or Chinese"),
            keywords:
              "language english german deutsch hindi हिन्दी chinese 中文 简体中文 sprache 语言 भाषा translate translation test",
          },
          {
            id: "sec-dev-api",
            label: say("API version"),
            hint: say("What mods can build against"),
            keywords: sayToFind("api version mod kit"),
          },
          {
            id: "sec-dev-endpoints",
            label: say("Endpoints"),
            hint: say("The calls a mod can make"),
            keywords: sayToFind("endpoints calls permissions reference"),
          },
          {
            id: "sec-dev-limits",
            label: say("Limits"),
            hint: say("What a mod may use"),
            keywords: sayToFind("limits memory quota rate"),
          },
          {
            id: "sec-dev-running",
            label: say("Running now"),
            hint: say("Mods that are running"),
            keywords: sayToFind("running processes mods active"),
          },
          {
            id: "sec-dev-testmods",
            label: say("Load a test mod"),
            hint: say("Try a mod from a folder"),
            keywords: sayToFind("test mod folder load sideload"),
          },
          {
            id: "sec-dev-testkeys",
            label: say("Test keys"),
            hint: say("Keys for testing mods"),
            keywords: sayToFind("test keys signing"),
          },
        ],
      },
    ],
  },
];

/** Every tab, flattened out of the groups — the order the rail renders them in. */
export const SETTINGS_TABS: readonly SettingsTabDef[] = SETTINGS_GROUPS.flatMap((g) => g.tabs);

/** The switches that decide whether a tab or a section exists at all (Mods spec §2: when a feature is
 *  off, its UI is gone). A new switched feature adds a field, and its line in `tabShown` or
 *  `sectionThere`. */
export interface SettingsFeatures {
  localAi: boolean;
  /** Whether PM offers connected apps on this computer (`mcpOffered`, decided in Rust). */
  apps: boolean;
  /** Voice input is on: the Voice mod runs. */
  voice: boolean;
  /** How the Connectors page is sorted now: search offers only the sections it has then. */
  connectorsBy?: ConnectorGrouping;
  /** The languages being tested can be chosen. */
  languages?: boolean;
}

/** Whether a page has this section with these features: what search offers and the assistant names. */
export const sectionThere = (
  s: SettingsSectionDef,
  { connectorsBy = "company", languages = false, localAi = true }: Partial<SettingsFeatures>,
): boolean =>
  (!s.by || s.by === connectorsBy) &&
  (!s.withMoreLanguages || languages) &&
  (!s.withLocalAi || localAi);

/** Whether a tab is on the rail with these features. */
export function tabShown(id: SettingsTab, features: SettingsFeatures): boolean {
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

/** Where the reader lands when the open tab vanishes: the first tab left in its group, or the first
 *  page of all if the whole group went.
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
  label: say("Reset this page"),
  hint: say("Back to how it came"),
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
        if (!sectionThere(s, features)) return [];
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
