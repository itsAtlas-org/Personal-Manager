// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mods tab's wire types (Mods spec §1.13): what the backend's `mods::tab` commands answer, field
// for field (camelCase, as serde writes them). The page draws these and decides nothing: every
// sentence, standing, access and refusal below is worded in Rust, and `ipc.ts` carries the wrappers.
//
// Two of these are pinned to Rust by tests: `ModsErrorCode` to `mods::tab::error::Code`, and the
// `ModsChangedCause` union to `mods::refresh`'s `CHANGED_*` constants.

import type { DirectProviderId } from "./directProviders";
import { say } from "../kit/lib/words";
import type { PickedFact } from "../kit/peoplePick";

/** Why a Mods command refused: the stable code to branch on (what button to draw, whether to retry)
 *  and the sentence to show as it is. */
export type ModsErrorCode =
  | "not-main-window"
  | "no-store"
  | "locked"
  | "not-installed"
  | "not-in-catalogue"
  | "bad-request"
  | "consent-expired"
  | "file-too-large"
  | "file-unreadable"
  | "not-a-mod"
  | "unsigned"
  | "safety-list"
  | "needs-newer-pm"
  | "api-retired"
  | "refused"
  | "not-from-catalogue"
  | "changed"
  | "grant-refused"
  | "not-allowed"
  | "offline"
  | "download-refused"
  | "dev-mode-off"
  | "confirm-mismatch"
  | "internal";

export interface ModsError {
  code: ModsErrorCode;
  message: string;
}

/** The typed refusal behind a caught rejection of a Mods command, or null for any other rejection.
 *  The backend rejects with `{code, message}` (no `op`, so `ipc.ts` passes it through untouched). */
export function modsErrorOf(e: unknown): ModsError | null {
  if (typeof e !== "object" || e === null) return null;
  const f = e as Record<string, unknown>;
  if (typeof f.code !== "string" || typeof f.message !== "string" || "op" in f) return null;
  return { code: f.code as ModsErrorCode, message: f.message };
}

/** A plain sentence for every code, for the day the backend sends one with no message of its own
 *  (the backend always words its refusals, so this is the page's last resort and never overrides
 *  it). `Record<ModsErrorCode, …>` makes a code added to the union without words a compile error. */
export const ERROR_WORDS: Record<ModsErrorCode, string> = {
  "not-main-window": say("This can only be done from PM's main window."),
  "no-store": say(
    "PM's data isn't open on this computer right now: it is locked, or another PM window is in charge.",
  ),
  locked: say("PM is locked. Unlock it and try again."),
  "not-installed": say("That mod isn't installed."),
  "not-in-catalogue": say("The catalogue doesn't list that mod, or PM hasn't downloaded it yet."),
  "bad-request": say("PM couldn't make sense of that request."),
  "consent-expired": say(
    "That screen ran out of time, so nothing was installed. Start again to get a fresh one.",
  ),
  "file-too-large": say("That file is too big to be a mod."),
  "file-unreadable": say("PM couldn't read that file."),
  "not-a-mod": say("That file isn't a mod PM can use."),
  unsigned: say(
    "That file isn't signed. PM only takes an unsigned file when developer mode is on.",
  ),
  "safety-list": say("PM's safety list says no to this one."),
  "needs-newer-pm": say("This mod needs a newer PM than this one."),
  "api-retired": say("This mod was made for an older PM, and its maker hasn't updated it."),
  refused: say("PM won't install this."),
  "not-from-catalogue": say(
    "That mod didn't come from the catalogue, so PM can't fetch it again. Install its file again.",
  ),
  changed: say("That mod changed while PM was working on it. Nothing was changed. Try again."),
  "grant-refused": say("PM can't allow that combination of permissions."),
  "not-allowed": say("PM doesn't allow that right now."),
  offline: say("PM couldn't reach the internet. Check your connection and try again."),
  "download-refused": say("PM refused the download because it wasn't what the catalogue promised."),
  "dev-mode-off": say(
    "Developer mode is off on this computer. Switch it on in Settings, under Developer.",
  ),
  "confirm-mismatch": say("That isn't the mod's id. Type it exactly as shown."),
  internal: say("Something went wrong inside PM. Try again."),
};

/** The sentence for a typed refusal: the backend's own words, else PM's for its code. */
export function modsErrorSentence(err: ModsError): string | null {
  if (err.message.trim()) return err.message;
  return Object.prototype.hasOwnProperty.call(ERROR_WORDS, err.code) ? ERROR_WORDS[err.code] : null;
}

/** What to tell the user about any caught rejection of a Mods command: the backend's own sentence
 *  when it sent a typed refusal (PM's own words for its code if it sent none), else an error's
 *  message, else `fallback`. */
export function failureText(e: unknown, fallback: string): string {
  const typed = modsErrorOf(e);
  if (typed) return modsErrorSentence(typed) ?? fallback;
  return e instanceof Error && e.message ? e.message : fallback;
}

// ---- The installed list ---------------------------------------------------------------------------

/** How a row stands, in kinds to branch on. */
export type ModStandingKind =
  | "running"
  | "waiting-for-you"
  | "paused-by-you"
  | "paused-frozen"
  | "paused-by-safety-list"
  | "removed-by-safety-list"
  | "paused-dev-mode"
  | "files-missing"
  | "files-changed"
  | "record-unreadable"
  | "api-unsupported"
  | "parked"
  | "installing"
  | "paused-other";

/** The one thing offered for a row: `turn-on` opens the first-open screen, `repair` is
 *  `repairMod`, `install-file-again` picks the file again, `uninstall` opens the uninstall dialog. */
export type ModFix =
  "none" | "turn-on" | "resume" | "repair" | "install-file-again" | "uninstall" | "update-pm";

export interface ModStanding {
  /** `mods.state`: active, paused, parked or installing. */
  state: string;
  /** `mods.state_reason`, as stored. */
  reason: string | null;
  kind: ModStandingKind;
  /** The sentence to show. */
  text: string;
  fix: ModFix;
  /** Active and turned on. */
  running: boolean;
}

/** Whether PM paused this mod because developer mode is off (the standing the backend calls
 *  `paused-dev-mode`, state reason `dev-mode`). The page never works a standing out for itself, so a
 *  mod paused for any other reason, or running, is never this. */
export function pausedForDevMode(mod: { state: Pick<ModStanding, "kind"> }): boolean {
  return mod.state.kind === "paused-dev-mode";
}

export type PermissionClass = "local" | "read" | "write" | "money" | "egress";
/** `never`: only a first-party mod may hold it, and this one isn't, so nothing asks for it. */
export type PermissionWhen =
  "auto" | "install" | "install-then-first-use" | "first-use" | "ask" | "never";

export interface ModPermission {
  id: string;
  /** The maker's reason, shown at install (author-written plain text). */
  why: string;
  class: PermissionClass;
  when: PermissionWhen;
  /** The stored decision, if any. */
  decision: "granted" | "denied" | null;
  /** What the dispatcher answers now: `asks` is a prompt at first use. */
  access: "allowed" | "asks" | "off";
  /** Why it is off, as a sentence. */
  offBecause: string | null;
}

export interface ModUpdateWaiting {
  version: string;
  kind: "approval" | "newer-pm";
  /** What it asks for beyond what was granted (`permission:ai`, `host:example.com`). */
  widenings: string[];
  needsApi: string | null;
  text: string;
}

export interface ModResumed {
  version: string;
  at: string;
  text: string;
}

/** One help entry a mod's manifest wrote (`contributions.help`). `body` is Markdown source. */
export interface ModHelpEntry {
  id: string;
  title: string;
  body: string;
}

/** One key slot a mod's manifest declares: the one host the key goes to and the one header it goes
 *  in, and whether a key is stored for it now (bound to this host and header). The key itself is
 *  never sent to the page; the user types it into PM's own field (`modSecretSave`). */
export interface ModSecretSlot {
  name: string;
  host: string;
  header: string;
  set: boolean;
}

export interface ModInfo {
  id: string;
  /** The one entry that is no row: a mod PM is still installing for this vault (the Map, once a
   *  migration says so). It has a tab and the Installing words and nothing else: no permissions, no
   *  files, nothing to uninstall, and the Mods tab's list leaves it out. */
  pending: boolean;
  name: string;
  description: string;
  /** What the row says; an unsigned row is third party whatever it claims (`signed`). */
  tier: "first" | "second" | "third";
  /** The publisher the signature and the update pin are about. */
  author: string;
  /** The people the mod credits (its manifest's `authors`), in its order; empty when it names none.
   *  Display only, and the mod's own claim like its name. Draw both through `makerCredit`. */
  authors: string[];
  /** `owner/repo`. */
  repo: string;
  commit: string;
  version: string;
  installedFrom: "catalogue" | "file" | "folder";
  signed: boolean;
  consented: boolean;
  /** PM installed this one itself (a pilot, once the person had documents) and it hasn't been turned
   *  on yet: the only case the first-open screen says "PM downloaded this for you". Set by the
   *  backend from what the auto-install wrote, never from the mod's id. */
  autoInstalled: boolean;
  state: ModStanding;
  permissions: ModPermission[];
  internetHosts: string[];
  /** The key slots the manifest declares (empty for most mods). */
  secrets: ModSecretSlot[];
  /** The monthly AI limit in dollars, or null until the person sets one (a paid call asks first). */
  aiCapUsd: number | null;
  /** What the person answered, on this computer, about the mod using their own key. */
  aiOwnKeys: AiOwnKeyAnswer[];
  /** What counts against the limit now: this month's settled spend plus the bookings still held.
   *  The limit's own ledger, which can differ from the Usage and cost table's best-effort log. */
  aiSpentUsd: number;
  /** The month that number is for (`YYYY-MM`). */
  aiMonth: string;
  /** The sidebar tab's label, when the mod has one. */
  navTab: string | null;
  calendarOverlay: string | null;
  /** Its panel on Focus, by the mod's words for it (#1309). */
  focusPanel: string | null;
  /** What it calls the things PM's assistant may suggest to move or to pause. */
  assistantThings: string | null;
  /** It is the switch for PM's own voice input (#1268). */
  voiceInput: boolean;
  /** The same for PM's meeting recorder (#1271). */
  voiceMeetings: boolean;
  /** Its tab can open on one of somebody's places now (`map.showPlace`): what "Show on map" on a record in
   *  People goes by (showPlace.ts). */
  showsPlaces: boolean;
  /** Its tab can be handed a repeating event now (`calendar.picked`): what "Add to" on an event in the
   *  Calendar goes by (addToMod.ts). */
  takesEvents: boolean;
  /** The mod's own help (`contributions.help`), shown in PM's "About this mod" panel. The maker's
   *  words: the title is a plain line and the body goes through `markdown.tsx` only. */
  help: ModHelpEntry[];
  /** `modIcon` answers it. */
  hasIcon: boolean;
  update: ModUpdateWaiting | null;
  resumed: ModResumed | null;
  installedAt: string;
  updatedAt: string;
}

/** A repeating event of one calendar, in PM's own list to tick from (`mod_repeating_events`). */
export interface RepeatingEvent {
  id: string;
  title: string;
  /** The day of its next occurrence (`YYYY-MM-DD`), today included. */
  next: string;
  /** Null when PM can't tell from the days. */
  repeat: { every: number; unit: "week" | "month" | "year" } | null;
}

/** A flight, a train or a stay that PM found in the person's calendars, for a mod's pick. */
export interface ModBooking {
  id: string;
  kind: "flight" | "train" | "stay";
  title: string;
  /** The event's own place: where a flight that Gmail made leaves from. */
  place: string | null;
  /** Each by the clock of the place it is at. `time` (`HH:MM`) is null for whole days. */
  from: { day: string; time: string | null };
  to: { day: string; time: string | null };
  /** Gmail made the event out of a booking. */
  gmail: boolean;
  calendar: string;
}

/** One that PM read out of a booking in the person's mail. */
export interface MailBooking {
  id: string;
  kind: ModBooking["kind"];
  title: string;
  /** Where a stay is. */
  place: string | null;
  from: ModBooking["from"];
  to: ModBooking["to"];
  /** The flight's or the train's. */
  number: string | null;
  /** The person's address that the mail came to. */
  account: string;
}

/** How far PM is with looking for them. */
export interface MailBookingsLook {
  /** All that was found since PM was unlocked. */
  found: MailBooking[];
  /** How many mails PM looked into, of how many that look like a booking. */
  looked: number;
  of: number;
  /** The accounts that didn't answer just now. */
  stopped: { source: string; account: string; why: string }[];
  has_mail: boolean;
}

/** A journey or a stay that a mod has already (`ui.pickBookings`), so that PM doesn't offer it again. */
export interface BookingHad {
  kind: ModBooking["kind"];
  /** The first and the last day. */
  from: string;
  to: string;
  time: string | null;
  number: string | null;
  /** What the places are called, each in several words: the town, the airport, its letters. A stay's hotel is
   *  in `end`. */
  start: string[];
  end: string[];
}

/** What a mod wants documents for (`ui.pickDocuments`), so that PM can put the likely ones first. */
export interface DocumentsWanted {
  /** Words that hardly stand anywhere else, such as a booking reference. */
  sure: string[];
  /** Words that may, such as a town. */
  words: string[];
}

/** One of the person's documents, for a mod's pick. */
export interface ModDocument {
  /** What the mod knows it by once it is ticked. */
  key: string;
  title: string;
  source_type: string;
  source_id: string | null;
  folder: string | null;
  /** When it was last changed, or else when PM got it (`YYYY-MM-DD`). */
  day: string;
  /** The wanted word that it has, or null. */
  has: string | null;
}

/** An event of the calendar, as `calendar.agenda` names one to a mod. */
export interface ModEvent {
  uid: string;
  start: string;
}

/** One thing PM knows of somebody, for a mod's pick (`people/for_remembering.rs`). */
export interface ModPersonFact extends PickedFact {
  /** What it is ticked by. */
  id: string;
}

/** Somebody of the address book, for a mod's pick. */
export interface ModPerson {
  key: string;
  name: string;
  facts: ModPersonFact[];
}

/** Who is at the event a mod's pick is for. */
export interface ModPeopleAt {
  title: string;
  people: ModPerson[];
  /** Guests who aren't in the address book, by the name on the invitation. */
  others: string[];
}

/** One event as PM will write it in Google Calendar for a mod (#1405). */
export interface ModCalendarSyncItem {
  key: string;
  title: string;
  /** The day it is counted from (`YYYY-MM-DD`). */
  start: string;
  repeat: { every: number; unit: "week" | "month" | "year" };
  /** What its description will say. */
  text: string;
  /** The title of the person's own event it came from, when that is in the calendar asked about. */
  own: string | null;
}

/** What PM's window shows of a mod's sync with Google Calendar. */
export interface ModCalendarSyncView {
  /** The calendar it goes to, while it is on. */
  on: string | null;
  /** It is being taken out of the calendar, and isn't all gone yet. */
  leaving: boolean;
  calendars: { id: string; name: string; account: string; blocked: string | null }[];
  items: ModCalendarSyncItem[];
  digest: string;
  events: number;
  /** How many events were changed in Google and wait for an answer in the mod. */
  changed: number;
  /** How many deletes wait for a yes. */
  asks: number;
  problem: string | null;
  last: string | null;
}

/** The kind of route a mod's AI call would take now (`mod_ai_prompt_info`). */
export type AiPromptRoute = "none" | "local" | "cloud" | "local-then-cloud" | "cloud-for-power";

/** What the money prompt is told about the route: facts about the person's own settings, never
 *  anything the mod supplied. `paid` means a cloud arm exists, so the prompt asks for a monthly
 *  limit; `unpriced` means PM cannot price the route and every call will be refused. */
export interface AiPromptInfo {
  route: AiPromptRoute;
  paid: boolean;
  unpriced: boolean;
  /** The person's whole Background cloud model list, in their order. Empty with no cloud arm. */
  cloudModels: string[];
  /** The Background role's local model (on battery, the one the policy set aside), or none. */
  localModel: string | null;
  suggestedCapUsd: number;
  /** The route's cloud model is on the person's own key, so the prompt names the company and asks.
   *  `cloudModels` is then that one model. */
  ownKey: AiOwnKey | null;
  /** The mod's monthly limit, when it has one: the prompt never writes over it. */
  capUsd: number | null;
}

/** On whose terms the person's key is: paid, a Gemini key that reads as free, or an OpenAI project
 *  they said shares data. */
export type AiKeyTerms = "paid" | "free" | "shared";

/** What the person was asked about their own key: sent back with their answer. */
export interface AiOwnKeyChoice {
  provider: DirectProviderId;
  terms: AiKeyTerms;
}

/** The own key a mod's request would go to. */
export interface AiOwnKey extends AiOwnKeyChoice {
  /** A free Gemini key on a free model: PM counts an answer as costing nothing. */
  countsNothing: boolean;
  /** The mod may already use AI, so a no keeps it off this key and changes nothing else. */
  aiAllowed: boolean;
}

/** An answer about a mod using the person's own key, given on this computer. */
export interface AiOwnKeyAnswer {
  provider: DirectProviderId;
  yes: boolean;
}

/** The largest monthly limit PM stores (`mods::ai::MAX_CAP_USD`; a Rust test holds them equal). */
export const MAX_AI_CAP_USD = 100000;

/** A mod's icon: a media type (`image/png` or `image/webp`) and its bytes in base64. */
export interface ModIcon {
  mediaType: "image/png" | "image/webp";
  data: string;
}

/** Turn a {@link ModIcon} into a `Blob` for `URL.createObjectURL`. The main window's CSP has no
 *  `pmmod:` in `img-src`, and a `blob:` URL is how the tab shows the icon without widening it. */
export function iconBlob(icon: ModIcon): Blob {
  const binary = atob(icon.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: icon.mediaType });
}

// ---- Installing -----------------------------------------------------------------------------------

export interface ConsentPermission extends ModPermission {
  /** An update asks for this and the installed version didn't. */
  isNew: boolean;
  /** The screen must send an answer for it (it is asked at install). */
  answerRequired: boolean;
  /** What the screen should start on: an earlier decision, else yes. */
  defaultAnswer: boolean;
}

/** What the consent screen shows before anything is installed (`installModFile`,
 *  `installFromCatalogue`, `approveUpdate`). Hand `token` and the user's answers to
 *  `installModConsented`. */
export interface ConsentScreen {
  token: string;
  id: string;
  name: string;
  description: string;
  version: string;
  /** The publisher the signature and the update pin are about. */
  author: string;
  /** The people the manifest credits, in its order; empty when it names none. The mod's own claim:
   *  for a file or folder nobody has checked, so are the publisher and the repository. */
  authors: string[];
  repo: string;
  /** The commit the maker's signed build came from (second party shows "reviewed at commit …"). */
  commit: string;
  /** `third` is an unsigned file: `unsigned` is then set, and author, repo and commit are only what
   *  the file claims about itself. */
  tier: "first" | "second" | "third";
  kind: "fresh" | "update" | "repair";
  installedVersion: string | null;
  /** `folder` is a developer's test folder (`loadTestMod`): `unsigned` is set, and `tier` is `third`
   *  whatever the manifest says. */
  from: "file" | "catalogue" | "folder";
  sha256: string;
  permissions: ConsentPermission[];
  internetHosts: string[];
  secrets: { name: string; host: string }[];
  navTab: string | null;
  calendarOverlay: string | null;
  focusPanel: string | null;
  assistantThings: string | null;
  voiceInput: boolean;
  /** The same for PM's meeting recorder (#1271). */
  voiceMeetings: boolean;
  /** What an update asks for that the installed version didn't. */
  widening: string[];
  /** Set for an unsigned file: the stark screen's extras. `null` for a signed mod. */
  unsigned: UnsignedScreen | null;
}

/** The stark screen of an unsigned file (`installUnsignedFile`): nobody has checked it, it is judged
 *  together with the other unsigned mods (D3), and installing asks the user to type its id. */
export interface UnsignedScreen {
  /** What the user types, exactly, to confirm: send it as `installModConsented`'s `confirmId`. */
  confirmId: string;
  /** It replaces an earlier unsigned install of this id: a fresh install, grants and secrets reset
   *  unless approved again, its stored data kept. */
  reinstall: boolean;
  /** The web engine is sealed (an unsigned mod can't be granted a read otherwise). */
  engineSealed: boolean;
  /** Set when the file asks for both reading the user's data and reaching outside PM: the user may
   *  allow one side, never both. */
  readOrInternet: {
    read: string[];
    internet: string[];
    /** Which side another unsigned mod already holds, if any. */
    heldByOthers: "read" | "internet" | null;
  } | null;
  /** Set when this is a developer's test folder and not a file: the folder, as a path to show. The
   *  screen then says the mod, and what it stores, last until PM restarts, and that the folder is
   *  read in place and never copied or changed. */
  testFolder: string | null;
  /** PM judges its permissions as those of Atlas's own mods: an `atlas.` test folder in a developer's
   *  build of PM, and nothing else. */
  judgedFirstParty: boolean;
}

/** What `devModeState` answers: developer mode for THIS device in this vault. */
export interface DevModeState {
  on: boolean;
  /** Why it reads as off when this device couldn't be named. */
  problem: string | null;
}

/** One row of the dispatch table, as `devKitInfo` lists it. */
export interface KitEndpoint {
  name: string;
  /** A frame asks (`call`) or PM tells a frame (`event`). */
  kind: "call" | "event";
  /** The permission it needs; null for what any session has. */
  permission: string | null;
  class: PermissionClass;
  /** `M.m` the API version it arrived in, was deprecated in, or was removed in. */
  added: string;
  deprecated: string | null;
  removed: string | null;
  /** Outside the API freeze (D13): may change in a minor. */
  experimental: boolean;
}

/** The build-time limits, in the units their names say. */
export interface KitLimits {
  callsPerSecond: number;
  callBurst: number;
  maxInFlight: number;
  maxArgsBytes: number;
  maxResultBytes: number;
  maxBinaryResultBytes: number;
  maxDocsPerCall: number;
  storageQuotaBytes: number;
  storageGrowthPerSecond: number;
  storageGrowthBurst: number;
  eventWindow: number;
  maxEventBytes: number;
  maxIdsPerEvent: number;
  eventCoalesceMs: number;
  maxPendingIds: number;
  // The experimental calls' limits (PR B); times in milliseconds.
  callTimeoutMs: number;
  aiMaxInFlight: number;
  aiCallsPerMinute: number;
  aiCallBurst: number;
  maxAiPromptBytes: number;
  maxAiMessages: number;
  maxAiOutputTokens: number;
  netMaxInFlight: number;
  netFetchesPerSecond: number;
  netFetchBurst: number;
  maxFetchRequestBytes: number;
  maxFetchResponseBytes: number;
  fetchConnectTimeoutMs: number;
  fetchTotalTimeoutMs: number;
  maxFetchRedirects: number;
  notifyMaxChars: number;
  notifyPerDay: number;
  secretAsksPerSession: number;
  // PR C's: the gifts, the embed and the links, the gift quota and the confirm window.
  giftMaxInFlight: number;
  giftsPerSecond: number;
  giftBurst: number;
  maxGiftsPerMod: number;
  embedMaxInFlight: number;
  embedsPerMinute: number;
  embedBurst: number;
  linksMaxInFlight: number;
  linksPerMinute: number;
  linkBurst: number;
  confirmTimeoutMs: number;
  // The map's squares (API 1.2).
  mapMaxInFlight: number;
  mapTilesPerSecond: number;
  mapTileBurst: number;
}

/** What `devKitInfo` answers: the Developer kit's rail sections. */
export interface DevKitInfo {
  api: {
    /** `M.m`, the mod API this PM serves. */
    version: string;
    /** The oldest major still served: the deprecation window's far end. */
    oldestMajor: number;
    /** The window, in words. */
    window: string;
    /** Names of the methods and events outside the API freeze. */
    experimental: string[];
  };
  endpoints: KitEndpoint[];
  limits: KitLimits;
  engine: {
    sealed: boolean;
    /** Why it isn't sealed, one sentence each. */
    unsealedReasons: string[];
    /** Connections that reached the sinkhole since launch. */
    sinkholeAttempts: number;
  };
  /** Each mounted frame's event counters. */
  sessions: { modId: string; sent: number; acked: number; dropped: number; closed: boolean }[];
}

/** What `devModeSwitch` did: developer mode now, and which unsigned mods it paused or resumed, and
 *  which test folders it unloaded (switching off ends every one: they last only for the session). */
export interface DevSwitch {
  on: boolean;
  paused: string[];
  resumed: string[];
  unloaded: string[];
}

/** A loaded test folder (`listTestMods`). The mod's own row, in `listMods`, says its name and state. */
export interface TestModStatus {
  id: string;
  /** The folder, as a path to show. */
  folder: string;
  /** Why the last reload didn't take, in words, until one does. The old files keep running. */
  problem: string | null;
  /** PM is watching the folder, so a save reloads it. Otherwise the Reload button is the way. */
  watching: boolean;
}

/** What `reloadTestMod` did. */
export interface Reloaded {
  /** What was read differs from what was running (a scan that matches restarts no frame). */
  changed: boolean;
  version: string;
}

export interface InstallResult {
  id: string;
  version: string;
  state: string;
  kind: "fresh" | "update" | "repair";
  pruned: string[];
  /** The user's answers were written as grants. When false, `grantsProblem` says why and the mod is
   *  installed with every install-time permission off until it is granted in the tab. */
  grantsSaved: boolean;
  grantsProblem: ModsError | null;
}

export interface Repaired {
  id: string;
  version: string;
  state: string;
}

/** Where a row stands after a resume or a first-open "Turn on". */
export interface ModStandingAfter {
  state: string;
  reason: string | null;
  /** The registry now serves it. */
  serving: boolean;
}

// ---- The catalogue ----------------------------------------------------------------------------------

export interface CatalogueEntry {
  id: string;
  name: string;
  description: string;
  tier: "first" | "second";
  author: string;
  repo: string;
  commit: string;
  version: string;
  permissions: { id: string; class: PermissionClass | "unknown" }[];
  installed: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
  needsNewerPm: boolean;
  apiRetired: boolean;
  /** On PM's safety list, in the list's words. */
  blocked: string | null;
  installable: boolean;
  whyNot: string | null;
}

export interface Catalogue {
  entries: CatalogueEntry[];
  /** How many more it lists, not installed here, that only a later PM can offer. */
  setAside: number;
  /** The catalogue can install now (an index inside its life). */
  usable: boolean;
  unavailable: string | null;
}

// ---- Uninstalling -----------------------------------------------------------------------------------

export interface UninstallPreview {
  id: string;
  name: string;
  leaves: {
    contentBytes: number;
    cacheBytes: number;
    documentDataBytes: number;
    filesBytes: number;
    navTab: string | null;
    calendarOverlay: string | null;
    focusPanel: string | null;
    assistantThings: string | null;
    voiceInput: boolean;
    /** The same for PM's meeting recorder (#1271). */
    voiceMeetings: boolean;
  };
  /** What stays: the tasks, milestones and documents the mod made. `keptDocuments` are notes that are
   *  its own by an older name (the Pinboard's, from before it was a mod): listed as kept, and never
   *  part of "also delete what it made". */
  stays: { tasks: number; milestones: number; documents: number; keptDocuments: number };
  removedBySafetyList: boolean;
  /** The Pinboard's notes, for the first-party Pinboard only (null for any other mod): what the
   *  dialog offers to keep first (D9). Read again when the person presses Uninstall. */
  notes: NotesPlan | null;
  /** What there is of the map to end, when this is the last installed mod that draws one (null for any
   *  other, and when there is nothing to undo). */
  map: MapToEnd | null;
}

export interface MapToEnd {
  /** What the parts PM kept by itself take up. */
  bytes: number;
  /** How many areas the person downloaded, and what those take up, wherever they are kept, with what is left
   *  of ones that PM doesn't list any more. */
  areas: number;
  areaBytes: number;
  /** What the lists of postcodes and towns take up. */
  listBytes: number;
  /** Whether one of those is on its way, which deleting them stops. */
  listComing: boolean;
  streaming: boolean;
  /** There is a list of areas PM couldn't read, which goes as well. */
  listUnread: boolean;
}

/** One note, as the uninstall dialog lists it. `title` is the person's own text: React text only. */
export interface NoteRef {
  key: string;
  title: string;
}

/** The Pinboard's notes against the store: what to save, what is saved, what cannot be. */
export interface NotesPlan {
  /** Notes with some text. */
  total: number;
  /** Still to save, in board order: no document yet, or edited since the last one. */
  toSave: NoteRef[];
  /** Documents already, unchanged since: skipped, never embedded again. */
  alreadySaved: number;
  /** Notes that cannot be documents (an unusual id); only the files keep them. */
  unsaveable: number;
  /** Whether PM's document engine is set up: saving as documents needs it, the files do not. */
  engineReady: boolean;
  /** The stored board's size in bytes, 0 when there is none. */
  boardBytes: number;
  /** `mod`: the board has moved into the mod, and PM keeps the old one. `onlyMod`: there never was
   *  another. `legacy`: it has not moved, PM's own copy is the board. */
  source: "mod" | "onlyMod" | "legacy";
}

/** One note saved as a document. `unchanged`: it was a document already and nothing was embedded. */
export interface NoteSaved {
  outcome: "saved" | "unchanged";
  documentId: number;
}

/** What writing the notes' `.md` files and the board file did. */
export interface ExportOutcome {
  folder: string;
  notesWritten: number;
  boardFile: string | null;
  /** The first thing that could not be written; nothing after it was tried. `noteIndex` is the
   *  position among the notes with text (0 first), null for the board file. */
  failed: { noteIndex: number | null; message: string } | null;
}

export interface GiftsDeleted {
  tasks: number;
  milestones: number;
  documents: number;
  /** The first thing that couldn't be deleted; the rest went regardless. */
  problem: string | null;
}

/** What the page removes from this device's `localStorage` after an uninstall. */
export interface ModPrune {
  /** Drop this tab id from `pm.nav.placement`'s `hidden` and `pinned`. */
  tab: string;
  /** Drop every `pm.fold.` key that, after the prefix, is exactly this or starts with this and a
   *  `:` (the Mods tab keys a mod's folds `mods.mod.<id>` and `mods.mod.<id>:<section>`). */
  foldPrefix: string;
}

export interface ModUninstalled {
  id: string;
  filesRemoved: boolean;
  giftsDeleted: GiftsDeleted | null;
  /** Whether what PM kept of the map went too; null when it wasn't asked for, or there was none. */
  mapDeleted: boolean | null;
  /** What of the map had to stay; null when nothing did. */
  mapLeft: MapLeft | null;
  prune: ModPrune;
}

/** What PM had to leave of the map. The files are named: they aren't encrypted, and can be on a drive of the
 *  person's own. */
export interface MapLeft {
  /** Something of what PM keeps by itself, in its own folder. */
  kept: boolean;
  /** Areas whose file couldn't be reached or deleted. PM still lists them. */
  areas: string[];
  /** Files in an area's place that aren't PM's. */
  strangers: string[];
  /** PM couldn't read all of a list of areas, so files of theirs may be in folders the person chose. */
  listUnread: boolean;
}

// ---- The disclaimer and the safety list ---------------------------------------------------------------

export interface ModsDisclaimerState {
  /** This device accepted it in this vault. */
  accepted: boolean;
  problem: string | null;
}

/** One strip, as `mods://notice` sends it and `modsSafetyStatus` derives it. */
export type ModNotice =
  | {
      kind: "paused";
      id: string;
      name: string;
      version: string;
      reason: string;
      fixedIn: string | null;
    }
  | { kind: "resumed"; id: string; name: string; version: string }
  | { kind: "removed"; id: string; name: string; version: string; reason: string }
  | { kind: "updateWaiting"; id: string; name: string; version: string }
  | { kind: "updateNeedsNewerPm"; id: string; name: string; version: string; needsApi: string }
  | { kind: "recordFault"; unreadable: boolean; text: string };

export interface ModsSafetyStatus {
  checked: {
    kind: "never" | "checked" | "stale";
    at: string | null;
    /** "Safety list not checked since 03-11-2026." for `stale`. */
    text: string | null;
  };
  /** This machine's record of the safety list is unusable. `damaged` offers the reset. */
  record: { kind: "damaged" | "unreadable"; text: string } | null;
  index: { seq: number; issued: string; expires: string; current: boolean } | null;
  notices: ModNotice[];
}

export interface ModsResetResult {
  reset: boolean;
  fetched: boolean;
  problem: string | null;
}

/** How "Try now" went (`retryAutoInstall`). */
export interface ModsRetryResult {
  /** The safety list was fetched and taken, so the install ran against a fresh one. */
  fetched: boolean;
  /** When it wasn't, why, in the backend's words. */
  problem: string | null;
}

/** What the page asks once it has the rows (`modsHandoverState`): the auto-installed mods that landed
 *  in this vault, and whether the Map's device-local view prefs still wait to be handed over. */
export interface ModsHandoverState {
  landed: string[];
  adoptMapPrefs: boolean;
  /** The Pinboard's three device nags wait to be handed to the mod (`adoptPinboardPrefs`). */
  adoptPinboardPrefs: boolean;
}

/** What the strips about the Pinboard's move say (`pinboardMoveState`). */
export interface PinboardMoveState {
  /** The mod held a board with content: both kept, the person chooses. */
  conflict: boolean;
  /** The mod's copy had characters replaced; the old row is unchanged. */
  repaired: boolean;
  /** A restore put the board back as it was when it moved into the mod (later edits are not in
   *  it), and the copy has landed. Drawn only when no conflict is open. */
  restored: boolean;
  /** The board cannot move as it is, and the install waits: it stays safe in PM's store. */
  refused: "unreadable" | "tooBig" | null;
}

/** Why `mods://changed` fired. The page's answer is the same for every cause: read the rows again. */
export type ModsChangedCause =
  | "recovered"
  | "installed"
  | "uninstalled"
  | "paused"
  | "resumed"
  | "consented"
  | "safety"
  | "updated"
  | "loaded"
  | "decided"
  | "dev-mode"
  | "test-mod"
  | "auto-installed"
  | "secret"
  | "ai-cap"
  | "unlocked";

export interface ModsChanged {
  cause: ModsChangedCause;
}

// ---- Connected apps (Mods spec 1.16) ---------------------------------------------------------------

/** What an app may read, and what it may do: permission ids, frozen by API 1.0.
 *  `calendar.details` is never offered. */
export type McpScope =
  | "tasks.read"
  | "projects.read"
  | "calendar.read"
  | "documents.text"
  | "assistant.ask"
  | "assistant.suggest"
  | "tasks.write"
  | "milestones.write"
  | "record.read"
  | "record.words";

/** One connected app as `mcpState` lists it. `paired` is false for a row this device holds no
 *  pairing for (made on another computer sharing the vault, or whose pairing was lost): it cannot
 *  connect here until it is connected again. */
export interface McpClient {
  id: number;
  name: string;
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
  paired: boolean;
}

/** What `mcpState` answers: never a token. When `offered` is false nothing else is meaningful. */
export interface McpState {
  /** Whether this computer shows connected apps at all. */
  offered: boolean;
  /** This device's switch, for the open vault. */
  on: boolean;
  clients: McpClient[];
  /** Whether the connection point is open now. */
  listening: boolean;
  /** PM's sentence for why it could not open, if it could not. */
  error: string | null;
}

/** What `mcpConnectApp` answers, once: the only time the token is ever in the page. `snippet` is the
 *  config text an app's client pastes, with the token inside it. */
export interface McpConnected {
  clientId: number;
  token: string;
  snippet: string;
}
