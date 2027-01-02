// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { invoke as tauriInvoke, Channel as TauriChannel } from "@tauri-apps/api/core";
import { emit, listen as tauriListen, type Event, type UnlistenFn } from "@tauri-apps/api/event";
import type { Update } from "@tauri-apps/plugin-updater";
import { said, saidIn } from "./said";
import { announceSettingSaved, isSettingWrite } from "./settingsSaved";
import {
  callBegins,
  callDid,
  callFailed,
  callTook,
  sendNotesWith,
  type PageNote,
} from "./ownRecord";
import type { DocumentView, PageDrawn, VersionView } from "./docView";
import { pushLanding } from "./documentFeed";
import { vaultStill, type VaultChange } from "./vaultChange";
import type {
  AnswerPiece,
  CopySettings,
  BackupCopies,
  DocumentCopyHere,
  DocumentVersions,
  EditAnswer,
  FileBroughtIn,
  FileCopies,
  HealthCompany,
  HealthYes,
  AskedLog,
  AskedStep,
  AccountLeft,
  AccountService,
  LinkedEverything,
  AssistantAppTalk,
  AssistantChange,
  EventChange,
  AssistantEntry,
  AssistantLog,
  AssistantMode,
  AssistantOutcome,
  AssistantPart,
  AssistantDraft,
  AssistantProposed,
  AssistantSwitches,
  ChatAccessRule,
  ChatArea,
  ChatAreaState,
  FollowOutcome,
  LocationReason,
  LocationState,
  RepairOutcome,
  TimeZoneMode,
  TimeZoneSetting,
  Tone,
  VaultFault,
  ComparedPlan,
  DictationBegun,
  DictationEvent,
  DayPlanState,
  HealthAccount,
  HealthFile,
  HealthHeld,
  MoodChange,
  MoodDay,
  MoodDiary,
  MoodDraft,
  MoodEntry,
  MoodQuestion,
  HealthSource,
  KeptHealthFile,
  MailAccount,
  MailAfter,
  MailDraft,
  MailDraftEdit,
  MailDraftKind,
  MailForWords,
  MailExpected,
  MailFiled,
  MailLists,
  MailLook,
  MailLookOver,
  MailPage,
  MailParty,
  MailReady,
  MailScope,
  MailGlimpse,
  MailMove,
  MailPiles,
  MailPileYes,
  MailRule,
  MailRuleCaught,
  MailRuleDraft,
  MailRuleThere,
  MailRuleWhen,
  MailRuleWords,
  MailTag,
  MailToday,
  MailWithPerson,
  MailWritten,
  MailSendOutcome,
  MailToFile,
  MailServerFound,
  Meeting,
  MeetingPill,
  RecordedMeeting,
  NotionStatus,
  OpenedMail,
  OwnRecord,
  WrittenTo,
  WrittenToPick,
  FoundPlace,
  OwnPlace,
  OwnPlaceKind,
  OfferedAt,
  OfferedViews,
  TickedPlace,
  VoiceOnline,
  VoiceTrying,
  VoiceWanted,
} from "./types";
import type {
  Catalogue,
  ConsentScreen,
  DevKitInfo,
  DevModeState,
  DevSwitch,
  AiOwnKeyChoice,
  AiPromptInfo,
  ExportOutcome,
  InstallResult,
  McpConnected,
  McpState,
  ModIcon,
  ModInfo,
  ModSecretSlot,
  ModNotice,
  ModStandingAfter,
  ModUninstalled,
  ModsChanged,
  ModsDisclaimerState,
  ModsHandoverState,
  PinboardMoveState,
  ModsResetResult,
  ModsRetryResult,
  ModsSafetyStatus,
  NotesPlan,
  NoteSaved,
  ModCalendarSyncView,
  Reloaded,
  Repaired,
  MailBookingsLook,
  DocumentsWanted,
  ModBooking,
  ModDocument,
  ModEvent,
  ModPeopleAt,
  ModPerson,
  RepeatingEvent,
  TestModStatus,
  UninstallPreview,
} from "./modsTypes";
import type { AppLanguage } from "../kit/lib/words";
import type { PlaceKeys } from "./showPlace";
import type { DirectProviderId } from "./directProviders";
import type {
  LocalGpuResidency,
  LocalReleaseSettings,
  AiProviderStatus,
  AccessAsk,
  AppLockMethods,
  AppLockRules,
  AppLockStatus,
  BackupEntry,
  BackupEvent,
  BackupFolderStatus,
  BackupMissedNote,
  BackupPlace,
  FolderBackups,
  AgendaEvent,
  BackupSchedule,
  BackupState,
  CalendarAccount,
  Attendee,
  CalendarEvent,
  CalendarFile,
  Birthdays,
  CalendarOverlay,
  FocusLineOpened,
  FocusModPanel,
  FocusStripLine,
  CalendarAccess,
  CalendarOverview,
  CalendarShared,
  ChatEvent,
  ChunkSpan,
  CompressResult,
  CompressSnapshot,
  ContextStatus,
  Conversation,
  EntryRef,
  OpenAnywhereChoice,
  OpenAnywhereStatus,
  PassphraseScore,
  CostSummary,
  DailyBriefing,
  Planning,
  DataLocations,
  DevFlightProbe,
  DevRetrievalExplain,
  DevSystemInfo,
  DevTableCount,
  DevTablePage,
  CloudProviderId,
  PaidProviderId,
  DirectProvidersState,
  KeyCheckResult,
  LimitView,
  RoleMove,
  ListRole,
  RoleName,
  RouteEdited,
  RouteStatusResult,
  Document,
  DocumentDraft,
  DocumentDrafts,
  DocumentEdit,
  ConnectedChange,
  ConnectedOpen,
  ConnectedWrite,
  BeforeTurning,
  JoinedText,
  PartedDocument,
  Turned,
  DocumentEditPolicy,
  DocumentLocation,
  DocumentWrite,
  DraftPreference,
  DriveAccount,
  DriveFolder,
  DriveScope,
  DuplicateReport,
  DriveStatus,
  DriveSyncState,
  ContactChange,
  ContactChangedDeleteAnswer,
  ContactConflictAnswer,
  ContactConflictRef,
  ContactDeletedAnswer,
  ContactLabelCollisionAnswer,
  ContactLabelDeletedAnswer,
  AppleAccount,
  AppleRelease,
  ContactsAccount,
  ContactsListsMode,
  ContactsMode,
  LinkedApple,
  ContactsSyncStatus,
  ContactsWaitingChanges,
  ForgotAppleLinks,
  LabelChange,
  LabelChangePreview,
  LabelGained,
  LabelGoogleAccount,
  EditingStatus,
  Entity,
  Flag,
  FlightEvidence,
  FocusExchange,
  FocusOrdered,
  FocusRoute,
  FocusTalk,
  ForgotContactsLinks,
  GoogleDisconnect,
  GoogleLivePart,
  GoogleLiveStatus,
  LinkedContacts,
  IcsFeedInfo,
  FeedDuplicate,
  ImageData,
  Importance,
  IndexOnlyFetch,
  IngestEvent,
  InstallProgressEvent,
  DetectedEndpoint,
  EndpointCheck,
  LocalAiSwitch,
  LocalBetterFit,
  LocalHardware,
  LocalLlmConfig,
  LocalLlmStatus,
  LocalMeasure,
  LocalRecommendations,
  LocalRescanCadence,
  LocalServedModel,
  MapAreaBounds,
  MapAreaPlace,
  MapAreaSize,
  MapAreaZoom,
  MapDataInfo,
  LocalTestResult,
  LocalTestSnapshot,
  LinkDifference,
  LinkedDevices,
  PowerSave,
  PowerSaving,
  PowerScope,
  PullInto,
  PullProgress,
  PullSnapshot,
  LanguageOptions,
  ICloudDrive,
  LocalFolder,
  LocalFolderSyncState,
  LocalSubfolder,
  ChatDisposition,
  DeletePreview,
  FileDisposition,
  MergePreview,
  MemoryKind,
  Message,
  NameDisposition,
  ChatIdentityReport,
  IngestJobState,
  MetadataProposal,
  ModelInfo,
  OcrStatus,
  OneDriveAccount,
  OneDriveFolder,
  OneDriveScope,
  OneDriveStatus,
  OneDriveSyncState,
  PictureAdded,
  Preference,
  AnswerFeedback,
  AnswerRating,
  EventKind,
  Milestone,
  MilestoneStatus,
  ChecklistItem,
  ImportResult,
  DupesReport,
  EventGuests,
  CreatedEvent,
  AddsUp,
  DueEventReminder,
  EventKept,
  EventProject,
  EventProjectReach,
  InteractionDraft,
  MeetingAnswer,
  MeetingAnswered,
  MePrompt,
  OwedMeeting,
  PeopleGuestMatch,
  ExpectedGuest,
  AtMeeting,
  MeetingToFill,
  PersonRef,
  TimelineCursor,
  TimelinePage,
  TouchEvery,
  ReachOut,
  MergeChoices,
  MergeDone,
  PeopleExportDone,
  PeopleExportScope,
  PeopleTableRow,
  PeopleFilter,
  PeopleImportOptions,
  PeopleImportPreview,
  PeopleImportResult,
  SafetyCheckResult,
  SafetyLine,
  PeopleNetwork,
  NetworkPreview,
  ExportPick,
  SnapchatPreview,
  ImportedChat,
  WhatsappOrder,
  LinkToSave,
  ReadLink,
  SavedLink,
  WhatsappPreview,
  PeopleMergePreview,
  PeopleSort,
  Person,
  PersonDraft,
  PersonOrder,
  PersonLabel,
  PersonRow,
  PmGuide,
  PersonSaved,
  Task,
  TaskInput,
  TaskPerson,
  TaskLane,
  TaskStack,
  TaskStackKind,
  TaskStatus,
  PlaintextExportOutcome,
  ProjectMeetings,
  ProjectOverview,
  ProjectProposalEvent,
  ProjectSize,
  GdriveBackupStatus,
  ProtonCliStatus,
  ProtonConnStatus,
  SignInPage,
  SpeakingBegun,
  SpeakingEvent,
  SizedVault,
  StoredWhere,
  FiledDocument,
  ReviewDecision,
  RetagEvent,
  RetagScope,
  RetagJobState,
  RetentionOutcome,
  ReviewEvent,
  TagProposalRow,
  RestoreSummary,
  SwitchOutcome,
  Settings,
  SetupLeft,
  SharedDrive,
  SwmRoot,
  SidecarStatus,
  SandboxReport,
  NetSelftest,
  StorageReport,
  SyncEvent,
  AdoptOutcome,
  LocalAccount,
  SharedVaultAd,
  SuggestedLocation,
  VaultLockStatus,
  VaultOpOutcome,
  CleanedUp,
  VaultStatus,
  SmartAppControlState,
  TagSummary,
  AccountMention,
  MilestoneMention,
  WebChoice,
  VoiceAloudChange,
  VoiceBy,
  VoiceCloudModel,
  VoiceKeyState,
  VoiceOnlineModel,
  SentenceRead,
  VoiceStatus,
  VoiceTidiedBy,
  FileChoices,
  FileReadingChoices,
  ReadingAgain,
  WebSearchState,
  WatchSorting,
  WatchedEntry,
  TrackedList,
  TrackedMapping,
  TrackedPart,
  TrackedTaken,
  Watching,
  EntriesInProject,
  EntriesWaiting,
  EntryDecision,
  WorkLog,
  WipeReport,
  WipeSelection,
  CalendarWriteLanded,
  CalendarCheck,
  CalendarSynced,
  ChoiceRequest,
  DeleteSettled,
  DeleteStart,
  EditLoad,
  EventPatchDraft,
  GuestNotice,
  HeldDeleteInfo,
  MoveRequest,
  NewEventDraft,
  Notify,
  RepeatPreset,
  RepeatRule,
  RepeatStart,
  RepeatView,
  Rsvp,
  RsvpScope,
  SeenSummary,
  SeriesChoices,
  SeriesScope,
  SplitAction,
  WithHeld,
  WaitingAnswer,
  WaitingChange,
  WriteOutcome,
} from "./types";

/** A rejected vault command, carrying the backend's classified `VaultFault` so the five
 *  vault recovery surfaces can branch on `fault.code` instead of string-matching. Its
 *  `message`/`toString()` stay the ready-to-show sentence, so the ~200 existing
 *  `String(e)` call sites keep rendering cleanly. */
export class VaultError extends Error {
  constructor(public readonly fault: VaultFault) {
    super(fault.message);
    this.name = "VaultError";
  }
  toString() {
    return this.message;
  }
}

/** The classified fault behind a caught error, or null for any other rejection. */
export const vaultFaultOf = (e: unknown): VaultFault | null =>
  e instanceof VaultError ? e.fault : null;

/** Whether a rejection is the backend's one structured error shape (Rust `Error::Vault`
 *  serializes `{code, op, path, message}`; every other variant stays a bare string). */
function isVaultFaultShaped(e: unknown): e is VaultFault {
  if (typeof e !== "object" || e === null) return false;
  const f = e as Record<string, unknown>;
  return typeof f.code === "string" && typeof f.op === "string" && typeof f.message === "string";
}

/** What may still be sent while the vault is changing: these touch no store, and something waits for
 *  each (the cover, the frozen-page watchdog, a frame's last save before PM quits, who closes PM anyway, a
 *  quit that ends without the page if it isn't answered in time). */
const NEEDS_NO_VAULT = new Set([
  "vault_change_status",
  "mods_heartbeat",
  "mod_frame_flushed",
  "quit_during_change",
  "set_unsaved_text",
  "answer_quit",
  "record_from_page",
]);

/** Questions Local AI asks on a timer, every second at the quickest, and never with arguments. While the
 *  vault is changing one of each waits and answers for all that come after it: a change can take
 *  minutes, and they would all go out at once at the end. */
const ASKED_ON_A_TIMER = new Set([
  "local_llm_status",
  "list_local_llm_models",
  "active_local_pull",
  "active_local_test",
  "active_local_measure",
]);
const askedAlready = new Map<string, Promise<unknown>>();

/** The one invoke used by every wrapper below: passes results and string rejections
 *  through (what Rust says in them in PM's language: lib/said.ts), and normalizes the single structured rejection shape into a
 *  `VaultError` — so no caller can ever see `[object Object]`, and no vault-path command
 *  can be missed by a per-wrapper list.
 *
 *  It is also where a successful settings write announces itself, for that same reason: the
 *  Settings footer's "Saved ✓" is fed from here rather than from a list of wrappers someone has to
 *  remember to extend (see lib/settingsSaved.ts). Only on success — a rejected write must never
 *  claim to have saved — and never for a `Channel`-streaming command, none of which are settings.
 *
 *  And it holds everything back while PM changes the vault's key or place (see lib/vaultChange.ts). */
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const still = NEEDS_NO_VAULT.has(cmd) ? null : vaultStill();
  if (still && ASKED_ON_A_TIMER.has(cmd)) {
    let asked = askedAlready.get(cmd);
    if (!asked) {
      asked = still.then(() => {
        askedAlready.delete(cmd);
        return send<T>(cmd);
      });
      askedAlready.set(cmd, asked);
    }
    return asked as Promise<T>;
  }
  if (still) await still;
  return send<T>(cmd, args);
}

/** Events and a call's progress carry Rust's words too. */
const listen = <T>(name: string, handler: (event: Event<T>) => void): Promise<UnlistenFn> =>
  tauriListen<T>(name, (event) => handler({ ...event, payload: saidIn(name, event.payload) }));

function channelTo<T>(cmd: string, onMessage: (message: T) => void): TauriChannel<T> {
  const channel = new TauriChannel<T>();
  channel.onmessage = (message) => onMessage(saidIn(cmd, message));
  return channel;
}

/** Also where PM's own record learns of a call that failed or took long (`ownRecord.ts`), whatever the
 *  caller does about it. */
async function send<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const began = performance.now();
  const pressed = callBegins(cmd);
  try {
    const out = await tauriInvoke<T>(cmd, args);
    const streams = Object.values(args ?? {}).some((a) => a instanceof TauriChannel);
    callTook(cmd, performance.now() - began, streams);
    if (isSettingWrite(cmd)) announceSettingSaved();
    // A mod's call answers with what the mod asked for, which is nobody's to change; ModFrame says its errors.
    return cmd === "mod_call" ? out : saidIn(cmd, out);
  } catch (e) {
    // Not about the record itself, or one failure would never end. The record keeps PM's English.
    if (cmd !== "record_from_page") callFailed(cmd, isVaultFaultShaped(e) ? e.message : e);
    if (isVaultFaultShaped(e)) throw new VaultError({ ...e, message: said(e.message) });
    throw typeof e === "string" ? said(e) : e;
  } finally {
    if (pressed) callDid(cmd, performance.now() - began);
  }
}

export const hasOpenRouterKey = () => invoke<boolean>("has_openrouter_key");

/** Whether an AI provider is available — a cloud key, a configured local endpoint, or an explicit
 *  "set up AI later". The keyless-onboarding gate reads this instead of {@link hasOpenRouterKey}
 *  (#295); combine with `lib/aiGate.aiReady`. */
export const aiProviderStatus = () => invoke<AiProviderStatus>("ai_provider_status");

/** Mark first-run onboarding complete (finished the wizard, with or without a model). */
export const setOnboardingDone = () => invoke<void>("set_onboarding_done");

/** Keep where a first set-up is, or forget it at its end (null). */
export const setSetupLeft = (left: SetupLeft | null) => invoke<void>("set_setup_left", { left });

export const setOpenRouterKey = (key: string) => invoke<void>("set_openrouter_key", { key });

export const hasOpenRouterBackgroundKey = () => invoke<boolean>("has_openrouter_background_key");

export const setOpenRouterBackgroundKey = (key: string) =>
  invoke<void>("set_openrouter_background_key", { key });

// ---- Your own provider keys (opt-in, off by default) --------------------------------------------
// No call returns a key: the webview learns presence and a check verdict. `saveDirectKey`,
// `recheckDirectKey` and `clearDirectKey` are deliberately NOT named `set_*`, so a refused key never
// ticks the Settings "Saved" announcement (`settingsSaved.isSettingWrite`).

/** The whole read model for the "Your own keys" section and the role blocks. Read-only, no network.
 *  A keychain that can't be read never fails it: that provider's `key` reads "unreadable". */
export const directProvidersState = () => invoke<DirectProvidersState>("direct_providers_state");

/** Turn a provider on or off. Off moves every role that was on it back to OpenRouter in the same
 *  transaction and returns the roles moved (the key is kept). */
export const setDirectOptIn = (provider: CloudProviderId, enabled: boolean) =>
  invoke<RoleMove[]>("set_direct_opt_in", { provider, enabled });

/** Check a pasted key against its provider and keep it only if the provider accepts it. The result
 *  says what was found and whether the key is now saved. */
export const saveDirectKey = (provider: CloudProviderId, key: string) =>
  invoke<KeyCheckResult>("save_direct_key", { provider, key });

/** Check the stored key again. The key stays whatever the answer. */
export const recheckDirectKey = (provider: CloudProviderId) =>
  invoke<KeyCheckResult>("recheck_direct_key", { provider });

/** Forget a provider's key (opt-in stays on) and return the roles that went back to OpenRouter. */
export const clearDirectKey = (provider: CloudProviderId) =>
  invoke<RoleMove[]>("clear_direct_key", { provider });

// ---- What PM reads in files and keeps of connected ones (commands/file_choices.rs) ----

export const fileChoices = () => invoke<FileChoices>("file_choices");

/** What is no longer to be kept goes at once. What has to be read again for the choices is read in the
 *  background, and `onReadingAgain` says how far that is. */
export const setFileChoices = (choices: FileReadingChoices) =>
  invoke<void>("set_file_choices", { choices });

export const onReadingAgain = (handler: (progress: ReadingAgain) => void): Promise<UnlistenFn> =>
  listen<ReadingAgain>("files-read-again", (e) => handler(e.payload));

// ---- Web search from chat (commands/web_search.rs) ----
// The key goes one way, as above. The search itself is part of `sendMessage`, for the one message it was
// switched on for or PM decided it for: nothing here asks Brave anything.

/** Whether there is a Brave key, and whether the composer offers its Web toggle. */
export const webSearchState = () => invoke<WebSearchState>("web_search_state");

/** Show or hide the composer's Web toggle. The key is kept. */
export const setWebSearchEnabled = (enabled: boolean) =>
  invoke<void>("set_web_search_enabled", { enabled });

/** Let PM decide before each answer whether to search the web, or don't. */
export const setWebSearchAuto = (auto: boolean) => invoke<void>("set_web_search_auto", { auto });

/** Keep a Brave key. It isn't tried first (a try is a search Brave charges for), and one that can't be
 *  Brave's is refused with nothing kept. Not a `set_*`, so a refusal never says "Saved". */
export const saveWebSearchKey = (key: string) => invoke<void>("save_web_search_key", { key });

/** Forget the Brave key. */
export const clearWebSearchKey = () => invoke<void>("clear_web_search_key");

// ---- A role's ordered list of models (commands/routes.rs) ----
// Not `set_*`: a refused edit must never show the Settings "Saved" tick, and the editor announces
// its own results. Every row is checked in Rust before it is stored (a provider must be on, keyed and
// not paused; this computer needs Local AI on and a model); nothing the page sends is trusted.

/** Every role's list and every row's status. Read again on `route://changed`. */
export const routeStatus = () => invoke<RouteStatusResult>("route_status");

/** Add a model to a role's list (at `at`, the end by default). `provider` is `local` for this
 *  computer (model ignored). The answer says how many saved OpenRouter models the FIRST edit left
 *  out, once. */
export const routeAdd = (
  role: ListRole,
  provider: CloudProviderId | "local",
  model: string,
  effort: string | null = null,
  at: number | null = null,
) => invoke<RouteEdited>("route_add", { role, provider, model, effort, at });

/** Move the row at `from` so it sits at `to`. `key` is the row (`RouteRow.key`) the person means:
 *  when the list changed under the page the backend refuses ("Your list changed. Here it is
 *  again.") and writes nothing, so a stale position never moves the wrong row. */
export const routeMove = (role: ListRole, from: number, to: number, key: string) =>
  invoke<RouteEdited>("route_move", { role, from, to, key });

/** Take a row out. The last row cannot go. Carries the row's key, like `routeMove`. */
export const routeRemove = (role: ListRole, index: number, key: string) =>
  invoke<RouteEdited>("route_remove", { role, index, key });

/** Set a direct row's effort; null is the role's default. Carries the row's key, like `routeMove`. */
export const routeSetEffort = (role: ListRole, index: number, key: string, effort: string | null) =>
  invoke<RouteEdited>("route_set_effort", { role, index, key, effort });

/** Write the default list (what a fresh install uses) as the role's own. */
export const routeReset = (role: ListRole) => invoke<RouteEdited>("route_reset", { role });

/** Give the assistant a list of its own (it starts as a copy of Background's), or take it away so that it
 *  follows Background again. Answers with every list as it now is. */
export const routeAssistantOwn = (own: boolean) =>
  invoke<RouteStatusResult>("route_assistant_own", { own });

/** "Use {model} from now on": put the row first in the role's list (inserted, or moved there). The
 *  not-working card calls this and then re-sends the failed message. */
export const promoteEntry = (role: RoleName, provider: CloudProviderId | "local", model: string) =>
  invoke<RouteEdited>("promote_entry", { role, provider, model });

/** "Try again now" on one row: forget that THIS row was remembered as not working, both the mark on
 *  its provider (a bad key, a rate limit) and the one on its model (busy, gone, settings out of
 *  date). Another model of the same provider that failed for its own reason stays remembered. */
export const routeTryAgain = (provider: CloudProviderId, model: string) =>
  invoke<void>("route_try_again", { provider, model });

/** Fires when a list was edited or a row's health may have changed. */
export const onRouteChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("route://changed", () => handler());

/** The person's own "my project shares data with this provider" tick-box. Display only. */
export const setDirectDataSharing = (provider: CloudProviderId, shares: boolean) =>
  invoke<void>("set_direct_data_sharing", { provider, shares });

/** Set a provider's daily spend limit in dollars (OpenRouter included), or clear it with null. Off is
 *  null, never 0: an amount that isn't above zero is refused. The write lifts a pause at once. */
export const setDailyLimit = (provider: PaidProviderId, usd: number | null) =>
  invoke<void>("set_daily_limit", { provider, usd });

/** OpenRouter's daily limit as its key block shows it. The three direct providers' ride in
 *  `directProvidersState`. */
export const openrouterLimitState = () => invoke<LimitView>("openrouter_limit_state");

export const getSettings = () => invoke<Settings>("get_settings");

/** The out-of-the-box default for every setting — the reset-to-default targets, and what the
 *  Settings tabs diff the live values against to show a per-control "Reset". */
export const settingsDefaults = () => invoke<Settings>("settings_defaults");

/** Current Windows Smart App Control state, so the updater can warn before a restart that SAC
 *  would silently block. Off-Windows / when SAC is absent this resolves to "unknown". */
export const smartAppControlState = () => invoke<SmartAppControlState>("smart_app_control_state");

/** Whether this is a Linux package install (rpm/deb) the in-app updater can't apply to — Tauri's
 *  updater only replaces an AppImage in place, so on a package install the updater UI points the
 *  user at reinstalling instead of a self-update that can't work. False on Windows, macOS, and the
 *  Linux AppImage. */
export const packageManagedLinux = () => invoke<boolean>("package_managed_linux");

/** The running macOS version (e.g. "14.5"), so the updater holds back an update that needs a newer
 *  macOS than this Mac has (see `macosUpdateBlock`). Null off macOS, or when it can't be read. */
export const macosVersion = () => invoke<string | null>("macos_version");

/** The newest release above this version, alphas included, as the updater plugin's `Update` takes it.
 *  Null when this is the newest. Only for somebody who wants to be told of alphas
 *  (`lib/alphaReleases.ts`); the plugin's own `check()` never sees one. */
export const checkAlphaReleases = () =>
  invoke<ConstructorParameters<typeof Update>[0] | null>("check_alpha_releases");

/** Turn query-time reranking on/off (a cross-encoder re-scores search hits). Stateless — never
 *  triggers a Rebuild; the effect lands on the next query. */
export const setReranking = (enabled: boolean) => invoke<void>("set_reranking", { enabled });

/** Whether background work chat pushes off the local model may use the cloud (#787). Off unless the
 *  person turns it on. */
export const setBackgroundCloudWhenPushedAside = (enabled: boolean) =>
  invoke<void>("set_background_cloud_when_pushed_aside", { enabled });

/** Scan the WHOLE library for documents held twice (#282), by identical opening text and by
 *  near-identical embeddings. It reports — nothing is deleted or merged. Replaces whatever the
 *  background check last found, since a full sweep answers every question those only sampled. */
export const scanDuplicates = () => invoke<DuplicateReport>("scan_duplicates");

/** What the last check found, or `null` if none has run this session (#711). Read on mount: the tab
 *  router unmounts the Documents view, so a background result held only in component state would be
 *  thrown away the moment the user looked at something else. */
export const duplicateSnapshot = () => invoke<DuplicateReport | null>("duplicate_snapshot");

/** Fire when a background duplicate check has updated that snapshot — after a sync or import run
 *  that actually landed something (#711). Never on a poll that found nothing. */
export const onDuplicatesUpdated = (handler: () => void): Promise<UnlistenFn> =>
  listen("duplicates://updated", () => handler());

/** Record that the user looked at a pair and is keeping both, so it stops being re-offered. The
 *  report is recomputed from scratch on every scan and writes nothing back, so without this a
 *  decision already made came back on every scan forever. */
export const dismissDuplicatePair = (a: number, b: number) =>
  invoke<void>("dismiss_duplicate_pair", { a, b });

/** Un-hide every dismissed pair — a narrowing the user made is one they can undo. */
export const restoreDuplicateDismissals = () => invoke<void>("restore_duplicate_dismissals");

/** Set the indexing-speed preference: "fast" (max throughput) or "gentle" (paced for low-end
 *  machines). Applies to the next Drive sync / file import. */
export const setIndexingSpeed = (speed: "fast" | "gentle") =>
  invoke<void>("set_indexing_speed", { speed });

/** The vault's search-language choices + current selection for the onboarding picker. */
export const languageOptions = () => invoke<LanguageOptions>("language_options");

/** Choose the vault's embedder ("search language"). Only valid while the vault is empty —
 *  changing it on a populated vault needs the Re-index flow (a later update). */
export const setVaultEmbedder = (embedderId: string) =>
  invoke<void>("set_vault_embedder", { embedderId });

/** Persist the user's IANA time zone (e.g. "Europe/London"). An empty string clears
 *  it (the backend then reasons in UTC). Validated against the tz database in Rust. */
export const setTimeZone = (zone: string) => invoke<void>("set_time_zone", { zone });

/** The stored time zone and whether it follows this computer (`mode` null: never stored, read as
 *  Auto). Two key reads, cheap enough for the main window's reconcile on every focus and minute. */
export const getTimeZoneSetting = () => invoke<TimeZoneSetting>("get_time_zone_setting");

/** Store Auto or Manual. Writes no zone: Auto's comes from the webview through `setTimeZone`. */
export const setTimeZoneMode = (mode: TimeZoneMode) => invoke<void>("set_time_zone_mode", { mode });

/** The main window's reconcile: follow this computer's zone unless the mode is Manual, recording Auto
 *  on a store that never had a mode, all under one lock. Says what it did, with the setting as it
 *  was before when it got that far; a zone the backend doesn't know is `refused`, writing nothing. A
 *  rejection is never about the zone (a store that isn't open), so it is worth asking again. */
export const followTimeZone = (device: string) =>
  invoke<FollowOutcome>("follow_time_zone", { device });

/** The computer's zone as the operating system reports it, or null when it can't be named. Compared
 *  with the webview's own to tell when only a restart will catch PM up with a change. */
export const osTimeZone = () => invoke<string | null>("os_time_zone");

/** The region format this computer is set to, as a language tag ("en-GB"), or null when it names none.
 *  `lib/regionFormat.ts` is its one reader. */
export const osRegionFormat = () => invoke<string | null>("os_region_format");

/** Whether this computer has opted in to the travel check's location read, in this vault (a
 *  per-device record only Rust reads; the toggle is never the authority). */
export const getTravelLocation = () => invoke<boolean>("get_travel_location");

/** Opt this computer in or out (main window only; any other window is refused). Answers what it is
 *  now, read back. Either way Rust forgets every remembered reading, so drop any copy you hold. */
export const setTravelLocation = (on: boolean) => invoke<boolean>("set_travel_location", { on });

/** Where this computer is, as zone names (never a position): what Rust remembers, after a read when
 *  one is due for `reason` and the caller is the main window. Not opted in: `not_opted_in` and
 *  nothing else. A rejection means the store isn't open (the opt-in can't be read). */
export const locationZone = (reason: LocationReason) =>
  invoke<LocationState>("location_zone", { reason });

/** Read a UI preference blob (theme axes, sidebar and calendar layout) from the encrypted store
 *  so it travels with the data folder. `null` when nothing is stored yet. */
export const getPref = (key: string) => invoke<string | null>("get_pref", { key });

/** Persist a UI preference blob. The backend only accepts a fixed allowlist of keys
 *  (`WEBVIEW_PREFS` in settings.rs: `appearance`, `project_ui`, `milestone_ui`, `calendar_ui`,
 *  `backup_ui`, `contacts_ui`), so this can't touch schema-critical settings. Developer mode is not one of them:
 *  it is Rust's alone, per device (`devModeState` / `devModeSwitch`). Neither is `pinboard`: the
 *  Pinboard is a mod now and its old board row is a frozen snapshot only Rust reads. */
export const setPref = (key: string, value: string) => invoke<void>("set_pref", { key, value });

/** The context meter's "use a larger model": this one OpenRouter model goes where chat's first
 *  OpenRouter row stands and no other row moves. Answers how many saved models the first edit of a
 *  list nobody had edited left out, as the list edits do. */
export const switchToLargerChatModel = (model: string) =>
  invoke<number>("use_larger_chat_model", { model });

/** The OpenRouter model catalogue (id, name, pricing) for the Settings picker. */
export const listModels = () => invoke<ModelInfo[]>("list_models");

// --- Cost logger (spec §11.2 / §17.1) ---

/** Per-model token spend + totals; refreshes the daily price cache on read. */
export const costSummary = () => invoke<CostSummary>("cost_summary");

/** Force a re-pull of OpenRouter pricing; returns the refreshed summary. */
export const refreshPricing = () => invoke<CostSummary>("refresh_pricing");

/** Toggle the UI help/explain mode (Step 4b). */
export const setHelpMode = (enabled: boolean) => invoke<void>("set_help_mode", { enabled });

/** Whether PM overwrites what it deletes from its store. */
export const getWipeOnDelete = () => invoke<boolean>("get_wipe_on_delete");

/** Turn wiping of deleted data on or off; it holds from the next delete. */
export const setWipeOnDelete = (enabled: boolean) =>
  invoke<void>("set_wipe_on_delete", { enabled });

// --- Biometric app-lock (soft UI gate, opt-in — spec §16.2) ---

/** Whether the app-lock is on, and whether this device can perform an OS verification. */
export const appLockStatus = () => invoke<AppLockStatus>("app_lock_status");

/** What the system takes besides the password to open PM. Null where the system says that itself (Windows). */
export const appLockMethods = () => invoke<AppLockMethods | null>("app_lock_methods");

/** Linux, when nobody installed PM's question with it (an AppImage): the system asks for an administrator's
 *  password. Resolves false when that was refused. */
export const setUpAppLock = () => invoke<boolean>("set_up_app_lock");

/** Turn the app-lock on/off. Enabling is rejected by the backend when unavailable, and while
 *  `prove_first` holds. */
export const setAppLock = (enabled: boolean) => invoke<void>("set_app_lock", { enabled });

/** What stands open on this computer and in PM's own settings (`guard::checkup`). Takes a moment. */
export const safetyCheck = () => invoke<SafetyCheckResult>("safety_check");

/** "That's fine for me" to a line of it, or taking that back. */
export const safetyAnswer = (mark: SafetyLine["mark"], fine: boolean) =>
  invoke<void>("safety_answer", { mark, fine });

/** When PM locks itself: after so many minutes without input (0 is never), and with the computer. */
export const setAppLockRules = (rules: AppLockRules) =>
  invoke<void>("set_app_lock_rules", {
    afterMinutes: rules.after_minutes,
    withComputer: rules.with_computer,
  });

/** Lock PM now. False when the lock is off, or can't work here. */
export const lockApp = () => invoke<boolean>("lock_app");

/** PM locked itself (true) or was unlocked. */
export const onAppLockChanged = (handler: (locked: boolean) => void): Promise<UnlistenFn> =>
  listen<boolean>("applock://changed", (e) => handler(e.payload));

/** Somebody is at this window (lib/appLock). */
export const appLockInput = () => invoke<void>("app_lock_input");

/** Open PM after `unlockApp` was rejected, which means that the system couldn't ask. Refused otherwise. */
export const openWithoutVerifying = () => invoke<void>("open_without_verifying");

/** Run the OS verification (Windows Hello, Touch ID, or the desktop's password window on Linux) to lift the lock.
 *  Resolves true on success, false when the user cancels/fails; rejects when the
 *  verifier can't run at all. */
export const unlockApp = () => invoke<boolean>("unlock_app");

// --- Shared & portable vaults (spec §2–6) ---

/** The vault's mode, whether it needs unlocking on this profile, encryption + location. */
export const vaultStatus = () => invoke<VaultStatus>("vault_status");

/** Retry opening the store after a transient boot-time open failure (an AV / search-indexer
 *  file lock, disk I/O). Resolves once the store opens (or falls through to the unlock prompt);
 *  rejects with the fresh error if it still can't open. */
export const retryOpenVault = () => invoke<void>("retry_open_vault");

/** Look through a vault that says it is part-way through a change, with its passphrase, and let it be
 *  opened again if it is whole (then `retryOpenVault`). Rejects, with nothing changed, when it isn't. */
export const checkHalfChangedVault = (passphrase: string) =>
  invoke<void>("check_half_changed_vault", { passphrase });

/** Create a fresh, empty store after PM found `pm.sqlite` missing. Deletes nothing — the
 *  Markdown vault, the metadata and the saved keys are all left in place, so a recovered
 *  store can still be restored over the top and a Rebuild can reconstruct the index from
 *  the Markdown. Only accepted while the carried fault is `store-missing`. */
export const createReplacementStore = () => invoke<void>("create_replacement_store");

/** Convert this device vault into a shareable, passphrase-protected one (re-keys the
 *  store and encrypts the Markdown via the one migration routine). Pass `targetLocation`
 *  to also move it to a cross-account-reachable folder in the SAME crash-recoverable
 *  migration — the guided share flow always does, since a shareable vault left in the
 *  per-user profile folder is unreachable by every other account. */
export const createShareableVault = async (passphrase: string, targetLocation?: string) => {
  // The move closes the store the frames save into: let them save first.
  await suspendModFrames("vault");
  return invoke<VaultOpOutcome>("create_shareable_vault", {
    passphrase,
    targetLocation: targetLocation ?? null,
  });
};

/** Change a shareable vault's passphrase: re-derive the key and re-encrypt the Markdown.
 *
 *  `confirmOwnershipTransfer` is required only when `status.ownership === "joined"` — a shared vault
 *  another Windows account created. Re-keying it locks every other account out until they're told the
 *  new passphrase AND makes this account the recorded owner, so the backend refuses without it. It is
 *  a deliberate speed bump against an accidental takeover, not an authorization control: pass it only
 *  when the user has actually ticked the box. */
export const changeVaultPassphrase = (newPassphrase: string, confirmOwnershipTransfer: boolean) =>
  invoke<VaultOpOutcome>("change_vault_passphrase", {
    newPassphrase,
    confirmOwnershipTransfer,
  });

/** Make a shareable vault private again: re-key to a device key and decrypt the Markdown
 *  (also withdraws the discovery marker other accounts see). Refused outright — with no
 *  confirmation to override it — when `status.ownership === "joined"`: it would re-key someone
 *  else's vault to THIS account's device key and move it out of the shared folder, with no
 *  passphrase that gets anyone back in. Leave the vault (`detachFromSharedVault`) instead. */
export const makeVaultPrivate = async () => {
  await suspendModFrames("vault");
  return invoke<VaultOpOutcome>("make_vault_private");
};

/** Encrypt the files of a private vault, or keep them as plain Markdown again. The key stays the one in
 *  this account's keychain. Refused on a shared vault, whose files are always encrypted. */
export const setFilesEncrypted = async (on: boolean) => {
  await suspendModFrames("vault");
  return invoke<VaultOpOutcome>("set_files_encrypted", { on });
};

/** "Clean up now": PM's database written anew with only what there still is, all of it under a new key. A
 *  shared vault's key comes from its passphrase, so that one needs it typed: a new one or the same. */
export const cleanUpVault = async (passphrase: string | null) => {
  await suspendModFrames("vault");
  return invoke<CleanedUp>("clean_up_vault", { passphrase });
};

/** Move the vault to another folder (e.g. a shared location), keeping key + policy.
 *  Refuses a folder that already holds a different vault — join that one instead. */
export const moveVault = async (folder: string) => {
  await suspendModFrames("vault");
  return invoke<VaultOpOutcome>("move_vault", { folder });
};

/** Whether PM is changing the vault's key or place right now, or stopped half-way. Answered during one. */
export const vaultChangeStatus = () => invoke<VaultChange>("vault_change_status");

/** Close PM in the middle of a change, which it was going to finish first. The next launch undoes it. */
export const quitDuringChange = () => invoke<void>("quit_during_change");

/** Subscribe to `vault://change`: one began, or ended, and how. */
export const onVaultChange = (handler: (status: VaultChange) => void): Promise<UnlistenFn> =>
  listen<VaultChange>("vault://change", (e) => handler(e.payload));

/** Unlock the current passphrase vault for this session and cache the key on this
 *  profile, so the next launch is silent. */
export const unlockVault = (passphrase: string) => invoke<void>("unlock_vault", { passphrase });

/** Score a candidate passphrase for the create/change strength meter (M-4). Advisory — the backend
 *  `validate_passphrase_strength` floor is the real gate; this just mirrors it so the meter agrees. */
export const scorePassphrase = (passphrase: string) =>
  invoke<PassphraseScore>("score_passphrase", { passphrase });

/** Subscribe to the non-blocking warning emitted when a vault's metadata was repaired on open (M-3):
 *  a silently-downgraded encryption policy that PM forced back on, or a failed integrity check. Also when
 *  another account asks for a shared vault with a PM that is too old to open it. */
export const onVaultMetaWarning = (handler: (message: string) => void): Promise<UnlistenFn> =>
  listen<string>("vault://meta-warning", (e) => handler(said(e.payload)));

/** Forget this profile's cached passphrase key, so it's asked for again next launch.
 *  Does not lock the current session. */
export const forgetVaultPassphrase = () => invoke<void>("forget_vault_passphrase");

/** Grant another account on this machine access to the shared vault folder (a name or
 *  SID). Requires a shareable vault that has moved OUT of this profile's private folder
 *  (an ACE inside the profile is unreachable for other accounts); a clear error otherwise. */
export const linkVaultAccount = (account: string) =>
  invoke<VaultOpOutcome>("link_vault_account", { account });

/** The shared vaults other accounts have advertised on this machine, filtered to ones this
 *  profile could join. Empty off-Windows (no machine-wide discovery folder there). */
export const listSharedVaults = () => invoke<SharedVaultAd[]>("list_shared_vaults");

/** Join an existing shared vault: unlock `folder` with the passphrase, cache the key for
 *  silent launches, and point this profile at it. The previous vault is set aside on disk,
 *  never deleted — `detachFromSharedVault` brings it back. */
export const adoptSharedVault = async (folder: string, passphrase: string) => {
  await suspendModFrames("vault");
  return invoke<AdoptOutcome>("adopt_shared_vault", { folder, passphrase });
};

/** Leave the shared vault: retire this profile's pointer (kept on record so Settings can
 *  offer a rejoin) and reopen the vault set aside at join time — or a fresh, EMPTY one for
 *  an owner whose vault physically moved into the shared folder. The shared folder itself
 *  is untouched. Callers confirm via DetachConfirm first — this is not a silent switch. */
export const detachFromSharedVault = async () => {
  await suspendModFrames("vault");
  return invoke<void>("detach_from_shared_vault");
};

/** Give up on a vault that a change was stopped in and that PM can't put right (`change_unfinished`), and go
 *  to a vault of this account's own. Deletes nothing: the vault stays as it is, the copy from before the
 *  change is kept until the person deletes it, and the next `vaultStatus` says in `notice` where both are. No
 *  store is open then, so there are no mods to ask. Callers confirm first. */
export const leaveVaultKeepCopy = () => invoke<void>("leave_vault_keep_copy");

/** Owner-side repair for a vault folder the OS is refusing (`fault.code === "denied"`):
 *  re-grant this account, restore the intended lockdown, and reopen the session. Works
 *  even against a hostile DACL (the folder's OS owner keeps implicit permission-editing
 *  rights); never elevates — on failure the UI shows a copyable admin recipe instead. */
export const repairVaultAccess = () => invoke<RepairOutcome>("repair_vault_access");

/** Owner-side deletion of the shared vault: remove it from the shared folder, leave a
 *  tombstone so every joined account is told it's gone at next launch, and switch this
 *  account back to a vault of its own. Distinct from make-private (keeps the data) and
 *  detach (leaves the shared copy). Returns non-fatal warnings. */
export const deleteSharedVault = () => invoke<VaultOpOutcome>("delete_shared_vault");

/** Joiner-side acknowledgement that the shared vault was deleted by its owner: switch back
 *  to a vault on this account (no rejoin breadcrumb — it's gone for good) and drop the
 *  cached key. Called from the one-time deletion notice. */
export const acknowledgeDeletedSharedVault = () => invoke<void>("acknowledge_deleted_shared_vault");

/** Subscribe to `vault://fault` — emitted when PM loses access to the shared vault folder
 *  mid-session (the store closed, or the writer-lock heartbeat started failing), so the
 *  app can raise a banner naming the real problem instead of a generic "vault is locked". */
export const onVaultFault = (handler: (fault: VaultFault) => void): Promise<UnlistenFn> =>
  listen<VaultFault>("vault://fault", (e) => handler(e.payload));

/** Where a shared vault should live so every account can reach it (null path ⇒ ask the
 *  user to pick a folder), plus whether that base looks writable from here. */
export const suggestSharedVaultLocation = () =>
  invoke<SuggestedLocation>("suggest_shared_vault_location");

/** The enabled local Windows accounts for the share wizard's picker; empty on failure or
 *  off-Windows (the UI falls back to the manual name/SID field). */
export const listLocalAccounts = () => invoke<LocalAccount[]>("list_local_accounts");

/** Export the Markdown vault as plaintext `.md` — the "never locked in" escape hatch (decrypts with
 *  the in-session key). The backend opens the folder picker itself (L-5: the export writes decrypted
 *  content, so its destination is never a webview-supplied path). Resolves to `null` if cancelled. */
export const exportPlaintextMarkdown = () =>
  invoke<PlaintextExportOutcome | null>("export_plaintext_markdown");

// Single-writer lock for a shared vault (spec §5).

/** Whether this instance is the active writer, or another profile holds the vault. */
export const vaultLockStatus = () => invoke<VaultLockStatus>("vault_lock_status");

/** "Continue here": ask the other live profile to hand the vault over (the backend takes
 *  it once they release), or take it immediately if they've already gone. */
export const continueHere = () => invoke<void>("continue_here");

/** Force-take a vault whose holder looks crashed (stale heartbeat). Show the
 *  "may not have saved its last change" warning before calling. */
export const forceTakeVault = () => invoke<void>("force_take_vault");

/** "Stop waiting", after "Continue here": the vault stays where it is, and isn't asked for any more. */
export const stopWaitingForVault = () => invoke<void>("stop_waiting_for_vault");

/** The reason this instance was curtained: it found another writer on open
 *  ("other-active"), or it handed the baton over on request ("handed-off"). */
export interface VaultCurtainEvent {
  reason: "other-active" | "handed-off";
  other_profile: string | null;
}

/** Subscribe to the curtain event (this instance stepped back from being the writer). */
export const onVaultCurtain = (handler: (e: VaultCurtainEvent) => void): Promise<UnlistenFn> =>
  listen<VaultCurtainEvent>("vault://curtain", (e) => handler(e.payload));

/** Subscribe to the acquired event (this instance took the vault over; lift the curtain). The store can
 *  still be closed: the passphrase may have been changed meanwhile, so read `vaultStatus()` first. */
export const onVaultAcquired = (handler: () => void): Promise<UnlistenFn> =>
  listen("vault://acquired", () => handler());

// --- Unsaved text and a quit (#1135; src-tauri/src/unsaved.rs) ---

/** Whether the document editor holds text that isn't saved: while it does, a quit asks first. */
export const setUnsavedText = (unsaved: boolean): Promise<void> =>
  invoke<void>("set_unsaved_text", { unsaved });

/** Answer a quit the backend holds. Without `goOn` it only hears that the page is asking; with it, PM
 *  quits and the text goes. */
export const answerQuit = (goOn: boolean): Promise<void> => invoke<void>("answer_quit", { goOn });

/** Subscribe to a held quit. Unanswered for a few seconds, the backend quits without the page. */
export const onQuitHeld = (handler: () => void): Promise<UnlistenFn> =>
  listen("quit://held", () => handler());

// --- Structured preferences (spec §4.5 — the typed model that replaces the Learning-You blob) ---

/** Every structured preference record (the Teach tab's list). */
export const listPreferences = () => invoke<Preference[]>("list_preferences");

/** What the form says of a memory beside its words, where it applies and until when. */
export interface MemoryDetails {
  kind: MemoryKind;
  person_id: number | null;
  starts_on: string | null;
}

/** Add something PM is to remember, as the user stated it (structured form or confirmed parse). Stored as
 *  user-stated + confirmed. `entityId` is required for one of a project. */
export const addPreference = (
  scope: string,
  entityId: number | null,
  condition: string | null,
  value: string,
  endsOn: string | null,
  more: MemoryDetails,
) => invoke<number>("add_preference", { scope, entityId, condition, value, endsOn, more });

/** Edit what PM remembers (also marks it confirmed). */
export const updatePreference = (
  id: number,
  scope: string,
  entityId: number | null,
  condition: string | null,
  value: string,
  endsOn: string | null,
  more: MemoryDetails,
) => invoke<void>("update_preference", { id, scope, entityId, condition, value, endsOn, more });

/** Delete something PM remembers, for good. */
export const deletePreference = (id: number) => invoke<void>("delete_preference", { id });

/** Parse a free-text sentence into a draft preference (the "in your own words" path); the form
 *  prefills with the result for the user to confirm before it is stored. */
export const parsePreferenceStatement = (text: string) =>
  invoke<DraftPreference>("parse_preference_statement", { text });

/** Import a memory/preferences export pasted from another AI: distils it into unconfirmed "imported"
 *  preferences the user reviews and keeps in Teach. Returns how many NEW records were staged. */
export const importAiMemory = (text: string) => invoke<number>("import_ai_memory", { text });

export const listConversations = () => invoke<Conversation[]>("list_conversations");

/** Start a conversation, optionally scoped to a project (Step 5) so its chat
 *  retrieval is confined to that project's documents. */
export const createConversation = (project?: string | null) =>
  invoke<Conversation>("create_conversation", { project: project ?? null });

export const getMessages = (conversationId: number) =>
  invoke<Message[]>("get_messages", { conversationId });

/** Rename a conversation (board card 7E). Latches the title as user-chosen so the background title pass
 *  never overwrites it. Returns the saved (trimmed/clamped) title. */
export const renameConversation = (conversationId: number, title: string) =>
  invoke<string>("rename_conversation", { conversationId, title });

/** Move a conversation into a project, or back to global with `null` (board card B). The scope follows
 *  the new home on the next send — retrieval re-narrows and future activity re-keys automatically. */
export const setConversationProject = (conversationId: number, project: string | null) =>
  invoke<void>("set_conversation_project", { conversationId, project });

/** Delete a conversation and everything it produced (board card 7G): its messages, its session, and —
 *  if the chat was indexed — its document, chunks/vectors/FTS rows and vault file. What PM remembers from
 *  it is kept, without the link to it, or goes as well with `memoriesToo`. Irreversible. */
export const deleteConversation = (conversationId: number, memoriesToo: boolean) =>
  invoke<void>("delete_conversation", { conversationId, memoriesToo });

/** How many things PM remembers, or asks about, from what was said in that chat. */
export const memoriesFromChat = (conversationId: number) =>
  invoke<number>("memories_from_chat", { conversationId });

/**
 * Send a message and stream the assistant's reply. `onEvent` fires for every
 * token, then once on completion (or error). The returned promise resolves when
 * the whole exchange is persisted.
 */
export function sendMessage(
  conversationId: number,
  content: string,
  onEvent: (event: ChatEvent) => void,
  /** Developer mode only: ask the backend to emit a `prompt` event with the exact assembled request
   *  before streaming, so the UI can show what was sent. Defaults off — a normal chat sends no prompt. */
  capturePrompt = false,
  /** The chat Thinking toggle (lib/chatPrefs `readShowThinking()`), read at send time. */
  showThinking = false,
  /** A click on the "not working" card: send THIS turn to exactly this model, once. The backend
   *  checks it against the person's own keys, settings and catalogue before anything is sent, and
   *  refuses it (as a list write would) when it isn't allowed. Absent for every ordinary send. */
  routeOverride: EntryRef | null = null,
  /** The entries the card said were already tried for this turn, echoed back on a re-send so the next
   *  card never offers one again. Only an exclusion list; nothing is sent to any of them. */
  tried: EntryRef[] | null = null,
  /** The composer's Web button, for this message only: with "on", `content`, as it is, also goes to
   *  Brave; with "auto", PM decides. The backend checks the key and the settings again. */
  webSearch: WebChoice = "off",
): Promise<void> {
  const channel = channelTo<ChatEvent>("send_message", onEvent);
  return invoke<void>("send_message", {
    conversationId,
    content,
    capturePrompt,
    showThinking,
    routeOverride,
    tried,
    webSearch,
    onEvent: channel,
  });
}

/** How full the selected model's context window is for a conversation, plus the meter/alert state
 *  (board card 7D). Cheap; the chat calls it after each reply and after a compress/undo. */
export const chatContextStatus = (conversationId: number) =>
  invoke<ContextStatus>("chat_context_status", { conversationId });

/** Compress the conversation now: fold the older turns into the rolling summary to reclaim context.
 *  Returns the condensed bullets + an Undo snapshot, or null when there is nothing to fold. */
export const compressChat = (conversationId: number) =>
  invoke<CompressResult | null>("compress_chat", { conversationId });

/** Undo a compression by restoring the snapshot the UI held from `compressChat`. */
export const revertCompress = (conversationId: number, snapshot: CompressSnapshot) =>
  invoke<void>("revert_compress", { conversationId, snapshot });

// --- Archivist: documents ---

export const sidecarStatus = () => invoke<SidecarStatus>("sidecar_status");

export const ensureSidecar = () => invoke<void>("ensure_sidecar");

export const listDocuments = () => invoke<Document[]>("list_documents");
/** Fetch one document by id (F-48) — resolves a citation id without refetching the whole list. */
export const getDocument = (id: number) => invoke<Document>("get_document", { id });

/** What a pinboard note became after ingest (source id `note:<widgetId>`). */
export interface NoteIngest {
  source_id: string;
  document_id: number;
  reviewed: boolean;
  project: string;
}

/** Ingest a pinboard note's text as an index-only document — it flows through review → proposal →
 *  project-importance like any doc. Idempotent on the widget id: an unchanged re-ingest is a no-op,
 *  an edited note re-embeds in place keeping its filing. The document persists if the note is
 *  deleted. */
export const ingestNote = (widgetId: string, title: string, text: string) =>
  invoke<NoteIngest>("ingest_note", { widgetId, title, text });

// The document editor (#1135). A refusal is an answer (`status: "refused"`), not a rejection, so a
// caller can branch on `because`; both writes embed the text first, so they can take a while.

/** Whether a document can be edited in place, only saved as a new one, or neither, and why. */
export const documentEditPolicy = (docId: number) =>
  invoke<DocumentEditPolicy>("document_edit_policy", { docId });

// A connected document is edited where it lives: in a watched folder, in Google Drive or in OneDrive.
// Only the document editor calls these three (scripts/check-document-write-fence.mjs).

/** Ask Google or Microsoft to let PM change files in the account this document is in. Answers with the
 *  document's policy as it is afterwards. */
export const allowConnectedEditing = (docId: number) =>
  invoke<DocumentEditPolicy>("allow_connected_editing", { docId });

export const openConnectedDocument = (docId: number) =>
  invoke<ConnectedOpen>("open_connected_document", { docId });

/** Save an edit into the document's own file. `mark` names what was opened. `anyway` is the person's yes
 *  to a file that won't look everywhere as it does in the editor. `idleMs` is how long ago the last of it
 *  was typed, for telling which change is the later one. */
export const saveConnectedDocument = (
  docId: number,
  mark: string,
  change: ConnectedChange,
  anyway: boolean,
  idleMs: number,
) => invoke<ConnectedWrite>("save_connected_document", { docId, mark, change, anyway, idleMs });

/** The edit of a document that isn't where it lives yet, and its earlier versions. */
export const documentVersions = (docId: number) =>
  invoke<DocumentVersions>("list_document_versions", { docId });

export const viewDocumentVersion = (id: string) =>
  invoke<VersionView>("view_document_version", { id });

/** Make a document of PM's own out of an earlier version, or, without an `id`, out of the edit that waits,
 *  which isn't sent any more then. */
export const keepDocumentVersion = (docId: number, id: string | null, title: string) =>
  invoke<DocumentWrite>("keep_document_version", { docId, id, title });

/** Delete an earlier version, or, without an `id`, the edit that waits. */
export const deleteDocumentVersion = (docId: number, id: string | null) =>
  invoke<DocumentVersions>("delete_document_version", { docId, id });

/** Send the edit that waits now, with the person's answer to each place that was changed on both sides. */
export const sendDocumentEdit = (docId: number, chosen: EditAnswer | null) =>
  invoke<DocumentVersions>("send_document_edit", { docId, chosen });

// A Google Doc or a Word file in the cloud as a document of PM's own that stays in step with it.

/** What the file has that a document of PM's can't hold. */
export const lookBeforeTurning = (docId: number) =>
  invoke<BeforeTurning>("look_before_turning", { docId });

export const turnIntoDocument = (docId: number) => invoke<Turned>("turn_into_document", { docId });

/** Don't turn this one when it is edited, although its account's files are. */
export const leaveAsFile = (docId: number) => invoke<void>("leave_as_file", { docId });

/** Somebody has the document in front of them: see whether its original was changed. What comes of it is a
 *  `document-edit`. */
export const followOriginal = (docId: number) => invoke<void>("follow_original", { docId });

/** The document stays in PM and the original where it is, and neither follows the other any more. */
export const endDocumentLink = (docId: number) => invoke<void>("end_document_link", { docId });

/** The documents that stay in step with files only this account reaches. `account` is its id, or a provider's
 *  beginning of one ("gdrive:") for all its accounts. */
export const documentsPartedBy = (account: string) =>
  invoke<PartedDocument[]>("documents_parted_by", { account });

/** Delete those of them that have no way to their originals now. Call it once the account is out. */
export const deletePartedDocuments = (documentIds: number[]) =>
  invoke<number>("delete_parted_documents", { documentIds });

/** `mine`, which was typed on `was`, with what came from the original since. Null: it has no original. */
export const joinDocumentText = (docId: number, was: string, mine: string) =>
  invoke<JoinedText | null>("join_document_text", { docId, was, mine });

/** An edit was sent, or a version came or went: the document's number. */
export const onDocumentEdit = (handler: (docId: number) => void): Promise<UnlistenFn> =>
  listen<number>("document-edit", (e) => handler(e.payload));

/** What the editor opens with. */
export const documentEditText = (docId: number) =>
  invoke<DocumentEdit>("document_edit_text", { docId });

/** Save over the document's own vault file. `baseHash` is the one the text was opened with, or the one
 *  the last save answered with. `title` renames it; null leaves the title it has. */
export const saveDocumentText = (
  docId: number,
  baseHash: string,
  text: string,
  title: string | null = null,
) => invoke<DocumentWrite>("save_document_text", { docId, baseHash, text, title });

/** What was typed in the editor and not saved. */
export const listDocumentDrafts = () => invoke<DocumentDrafts>("list_document_drafts");

export const readDocumentDraft = (id: string) =>
  invoke<DocumentDraft | null>("read_document_draft", { id });

/** `store` is the one `listDocumentDrafts` named: nothing goes into another vault. */
export const keepDocumentDraft = (store: string, draft: DocumentDraft) =>
  invoke<void>("keep_document_draft", { store, draft });

/** Saved, or thrown away by the person. */
export const forgetDocumentDraft = (id: string) => invoke<void>("forget_document_draft", { id });

/** New document, or Save as when `copyOf` is the document the text was opened from (the copy takes its
 *  tags and importance). An empty `project` leaves it Unsorted, where PM proposes a filing. An empty
 *  `title` is taken from the text's first line. */
export const createDocument = (
  title: string,
  project: string,
  text: string,
  copyOf: number | null = null,
) => invoke<DocumentWrite>("create_document", { title, project, text, copyOf });

/**
 * Dev-only (debug builds): drive the index-only substrate (board card 3) through its reducer without
 * a real connector. `kind` is "add" (ingest `body` as a new index-only item titled `title`), "update"
 * (re-embed from `body`), "delete", "rename" (to `externalRef`), or "source_failure". The backend
 * command is compiled out of release builds, so only call this behind `isDevBuild`
 * (the central build-time signal in `lib/capabilities`) — a TEST HARNESS, never the runtime
 * Developer mode (issue #78).
 */
export const devApplyChangeEvent = (
  kind: "add" | "update" | "delete" | "rename" | "source_failure",
  sourceId: string,
  title: string | null,
  body: string | null,
  externalRef: string | null,
) => invoke<void>("dev_apply_change_event", { kind, sourceId, title, body, externalRef });

/** Ingest files/folders, streaming progress for each item. `copyPhotosToVault` is the drag-drop
 *  opt-in to save dropped originals into the vault's `photos/` folder (photos only; default off). */
export function ingestPaths(
  paths: string[],
  onEvent: (event: IngestEvent) => void,
  copyPhotosToVault = false,
): Promise<void> {
  const channel = channelTo<IngestEvent>("ingest_paths", onEvent);
  return invoke<void>("ingest_paths", { paths, copyPhotosToVault, onEvent: channel });
}

/** Re-read the Markdown vault and rebuild the search index from it, then re-index connected
 *  (index-only) items from their full bodies. Each document is rebuilt in place and documents whose
 *  vault file is gone are swept at the end, so search keeps working throughout — the exception is a
 *  changed search language, where the vector index must be cleared before it can be resized.
 *  Runs detached: it keeps going if the caller unmounts, or even if the app is closed and reopened
 *  (it resumes on launch, continuing rather than restarting). Progress is broadcast on
 *  `ingest://progress` — subscribe with {@link onIngestProgress} and read {@link rebuildStatus} on
 *  mount for anything missed. Rejects if a rebuild is already running. */
export function rebuildIndex(): Promise<void> {
  return invoke<void>("rebuild_index");
}

// --- Developer mode (issue #78): read-only inspection surfaces ---
// All are harmless reads (always registered in the backend); the UI that calls them is gated by
// the runtime `devMode` (see lib/capabilities). The backend redacts before returning, so these
// payloads are already safe to display.

/** Running vault's index-time + runtime facts for the Dev tab's System panel. */
export const devSystemInfo = () => invoke<DevSystemInfo>("dev_system_info");

/** Row counts for every inspected table (incl. the derived indexes + `settings`). */
export const devTableCounts = () => invoke<DevTableCount[]>("dev_table_counts");

/** The browsable table names for the Dev tab's table picker. */
export const devTableList = () => invoke<string[]>("dev_table_list");

/** A redacted page of one allow-listed table (newest rows first). `limit` is capped at 200. */
export const devTableRows = (table: string, limit: number, offset: number) =>
  invoke<DevTablePage>("dev_table_rows", { table, limit, offset });

/** The chunk breakdown for one document — the in-context Documents inspector. Content is
 *  length-only (the `chunks` projection), ordered by ordinal, capped at 500. */
export const devDocumentChunks = (documentId: number) =>
  invoke<DevTablePage>("dev_document_chunks", { documentId });

/** Run a query through the live hybrid retriever and return each candidate's per-stage scores
 *  (issue #81). Read-only; chunk bodies come back as truncated previews. `k` defaults to 6,
 *  clamped 1–50. Embeds via the sidecar, so it needs the document engine ready. */
export const devRetrievalExplain = (
  query: string,
  project?: string,
  k?: number,
  conversationId?: number,
) => invoke<DevRetrievalExplain>("dev_retrieval_explain", { query, project, k, conversationId });

/** The travel check's Step 0 probe: over the mirrored Google events of the last and next 365 days,
 *  how many Gmail made, carry both zones, keep different clocks and say "flight", what each flight
 *  rule accepts, and the legs from 30 days back to 30 ahead. Counts, zones and times only: no title,
 *  place, guest or event id. */
export const devFlightProbe = () => invoke<DevFlightProbe>("dev_flight_probe");

/** The untrusted-file worker's OS-confinement state, for the Dev tab's Sandbox panel (issue #286).
 *  A harmless read; off Windows it reports `unsupported`. */
export const devSidecarSandboxReport = () => invoke<SandboxReport>("dev_sidecar_sandbox_report");

/** Dev-only (debug builds): ask the running worker to attempt one outbound socket and report whether
 *  the OS refused it — live proof the Windows confinement denies network (issue #286). The backend
 *  command is compiled out of release builds, so only call this behind `isDevBuild`
 *  (the central build-time signal in `lib/capabilities`). Needs the document engine ready. */
export const devSidecarNetSelftest = () => invoke<NetSelftest>("dev_sidecar_net_selftest");

/** In-chat "Retrieval explain" (card 7H): the same instrumented read as the dev panel, for
 *  graduated users. When `k` is omitted it defaults to the user's saved retrieval depth (what a
 *  real chat turn uses); pass an explicit `k` to preview a different candidate pool without
 *  committing it. Passing `conversationId` applies the same in-window chat dedup a live turn here
 *  would, so the explained pool is the pool the answer came from. Read-only; needs the engine ready. */
export const retrievalExplain = (
  query: string,
  project?: string,
  k?: number,
  conversationId?: number,
) => invoke<DevRetrievalExplain>("retrieval_explain", { query, project, k, conversationId });

/** Commit the retrieval depth `k` — the candidate pool that reaches the reranker — as the value
 *  every future chat turn retrieves at (card 7H). Clamped 1–50 in the backend; stateless. */
export const setRetrievalK = (k: number) => invoke<void>("set_retrieval_k", { k });

/** Set the confidence-gate threshold — the minimum top rerank score for PM to trust its grounding. A
 *  number turns the gate ON at that score; `null` turns it OFF. On by default. Below the threshold PM
 *  hedges instead of grounding on a weak match. Stateless; calibrated in Developer mode (card #402). */
export const setRetrievalConfidenceThreshold = (threshold: number | null) =>
  invoke<void>("set_retrieval_confidence_threshold", { threshold });

// --- Archivist: sorting review & organisation (Step 4) ---

/** Every tag in the registry — projects and free-form labels — with its kind and use count (#276).
 *  Feeds the composer's `@` autocomplete, which is how anyone discovers that pinning a tag exists. */
export const listTags = () => invoke<TagSummary[]>("list_tags");

/** Every milestone as the `@` menu offers it: live ones soonest first, finished and archived last. */
export const listAccountMentions = () => invoke<AccountMention[]>("list_account_mentions");
export const listMilestoneMentions = () => invoke<MilestoneMention[]>("list_milestone_mentions");

/** Distinct project labels across all documents. */
export const listProjects = () => invoke<string[]>("list_projects");

/** Documents still awaiting the sorting review (`reviewed = false`). */
export const reviewQueue = () => invoke<Document[]>("review_queue");
/** Just the review-queue length for the sidebar badge (F-47) — avoids materialising the whole queue. */
export const reviewQueueCount = () => invoke<number>("review_queue_count");

/** The AI proposals persisted for documents still in the review queue. Documents hydrates its
 *  in-memory cache from this on load, so re-opening the app repaints proposals the model already
 *  produced instead of re-billing for them. */
export const cachedProposals = () =>
  invoke<{ document_id: number; proposal: MetadataProposal }[]>("cached_proposals");

/** Ask the AI to propose project/tags/importance for the unreviewed documents,
 *  streaming each proposal back as it's ready. Pass `documentIds` to scope it. */
export function proposeMetadata(
  onEvent: (event: ReviewEvent) => void,
  documentIds?: number[],
): Promise<void> {
  const channel = channelTo<ReviewEvent>("propose_metadata", onEvent);
  return invoke<void>("propose_metadata", { documentIds: documentIds ?? null, onEvent: channel });
}

/** Confirm a review pass — writes the metadata and logs every correction. Answers with what
 *  `undoReview` needs to take it back. */
export const commitReview = (decisions: ReviewDecision[]) =>
  invoke<FiledDocument[]>("commit_review", { decisions });

/** Take an approval back: the documents wait again as they did. Answers with the ones that do; one that
 *  was changed since is left as it is. */
export const undoReview = (filed: FiledDocument[]) => invoke<number[]>("undo_review", { filed });

// --- Whole-library re-tag (#580) ---

/** How many documents a re-tag pass would cover, and how many model calls that is. Read-only. */
export const retagScope = () => invoke<RetagScope>("retag_scope");

/** Propose a tag vocabulary for the whole library and hand it back UNUSED, so it can be edited
 *  before anything is labelled from it. Nothing is written or staged. */
export const proposeRetagVocabulary = () => invoke<string[]>("propose_retag_vocabulary");

/** Label every document from the given (user-approved) vocabulary. STAGES proposals only —
 *  nothing is written until `commitRetag`.
 *
 *  Takes NO callback: progress goes out globally on `retag://progress` ({@link onRetagProgress}),
 *  because a per-call Channel is only heard by the component that invoked the command — and the tab
 *  router unmounts that component. Do not re-add one alongside the global emit; both live at once
 *  would count every batch twice. */
export const applyRetagVocabulary = (vocabulary: string[]) =>
  invoke<void>("apply_retag_vocabulary", { vocabulary });

/** The re-tag pass's live snapshot — read on mount to rejoin a pass that is still running, or to
 *  collect the vocabulary/result of one that finished while this view was unmounted. */
export const retagStatus = () => invoke<RetagJobState>("retag_status");

/** Remove a free-form tag from every document that carries it — vault, mirror and registry.
 *  Returns how many documents were rewritten. */
export const deleteTag = (name: string) => invoke<number>("delete_tag", { name });

/** Rename a free-form tag everywhere, folding into `next` if that tag already exists.
 *  Returns how many documents were rewritten. */
export const renameTag = (old: string, next: string) =>
  invoke<number>("rename_tag", { old, new: next });

/** The staged proposals that would actually change something. */
export const listTagProposals = () => invoke<TagProposalRow[]>("list_tag_proposals");

/** Throw a staged pass away without applying any of it. */
export const discardTagProposals = () => invoke<void>("discard_tag_proposals");

/** Apply the staged tags for these documents — tags only; project and importance are untouched. */
export const commitRetag = (documentIds: number[]) =>
  invoke<number>("commit_retag", { documentIds });

/** Mark a document as replaced by a newer one (#1452), or take the mark off with null. Returns it as it
 *  now stands. */
export const setDocumentReplacedBy = (documentId: number, replacedBy: number | null) =>
  invoke<Document>("set_document_replaced_by", { documentId, replacedBy });

/**
 * Edit one already-reviewed document's metadata (an after-the-fact correction).
 *
 * `alsoProjects` is the document's non-primary memberships (#275). It is REPLACED wholesale, not
 * merged, so a caller that only means to change the importance must pass the current list back —
 * `doc.linked_projects` — exactly as it already has to for `tags`.
 */
export const setDocumentMetadata = (
  documentId: number,
  project: string,
  alsoProjects: string[],
  tags: string[],
  importance: Importance,
) =>
  invoke<Document>("set_document_metadata", {
    documentId,
    project,
    alsoProjects,
    tags,
    importance,
  });

// --- Canonical entities (the Teach tab; entity-resolution foundation) ---

/** Project entities with their aliases (the Teach tab's list). */
export const listEntities = (kind?: string) =>
  invoke<Entity[]>("list_entities", { kind: kind ?? null });

/** Record a forward-going alias for a project entity. Rejected (not folded) if the alias
 *  already belongs to another project — that's a merge. */
export const addEntityAlias = (entityId: number, alias: string) =>
  invoke<void>("add_entity_alias", { entityId, alias });

/** Remove an alias from a project entity — reverse a name/merge decision from Teach. */
export const removeEntityAlias = (entityId: number, alias: string) =>
  invoke<void>("remove_entity_alias", { entityId, alias });

/** Rename a canonical project — a one-row identity update that also rewrites its documents'
 *  vault frontmatter + cache to the new name. */
export const renameEntity = (entityId: number, newName: string) =>
  invoke<void>("rename_entity", { entityId, newName });

/** Merge `fromId` into `intoId`: fold aliases, repoint every document, delete the source.
 *  The headline action — folds a name variant into its canonical so it never recurs. */
export const mergeEntities = (fromId: number, intoId: number) =>
  invoke<void>("merge_entities", { fromId, intoId });

/** What merging `from` into `into` would move — the live counts behind the type-to-confirm
 *  ceremony. Read-only and cheap; safe to call whenever the target changes. Rejects the same
 *  impossible pairs the merge itself would (same project, out of Unsorted, unknown name). */
export const mergeProjectPreview = (from: string, into: string) =>
  invoke<MergePreview>("merge_project_preview", { from, into });

/** Fold `from` into `into` by project name: move its files, chats, milestones and activity
 *  history to the target, then permanently delete the source project. Irreversible. */
export const mergeProjects = (from: string, into: string) =>
  invoke<void>("merge_projects", { from, into });

/** Delete ONE document. A saved chat routes to the conversation delete (they are one object); an
 *  index-only document loses PM's pointer + manifest entry only, never the file at the provider;
 *  a vault document loses its rows and its Markdown. Irreversible. */
export const deleteDocument = (documentId: number) =>
  invoke<void>("delete_document", { documentId });

/** Delete, in one go, those of `documentIds` whose source is STILL unreachable or deleted — the
 *  backend re-checks, so an item a sync brought back in the meantime is kept. Same per-kind rules as
 *  `deleteDocument`. Resolves to how many were deleted. Irreversible. */
export const deleteUnreachableDocuments = (documentIds: number[]) =>
  invoke<number>("delete_unreachable_documents", { documentIds });

/** Drop the documents whose vault file was deleted outside PM (#1024), as a Rebuild would. Call it
 *  as a document list loads. Resolves to how many went; 0 when it couldn't be sure (a Rebuild or
 *  import running, part of the vault unreadable, or no Markdown found at all). */
export const reapDeletedVaultDocuments = () => invoke<number>("reap_deleted_vault_documents");

/** What deleting `project` would affect — the live counts behind its confirmation ceremony. */
export const deleteProjectPreview = (project: string) =>
  invoke<DeletePreview>("delete_project_preview", { project });

/** Delete `project`, disposing of its contents as chosen. Milestones are ALWAYS destroyed; tasks
 *  are ALWAYS kept, without a project. Irreversible in every combination. */
export const deleteProject = (
  project: string,
  disposition: {
    files: FileDisposition;
    chats: ChatDisposition;
    name: NameDisposition;
  },
) =>
  invoke<void>("delete_project", {
    project,
    files: disposition.files,
    chats: disposition.chats,
    name: disposition.name,
  });

// --- Personal Assistant: focus view & projects (Step 5, spec §4) ---

/** Every project with its triage metadata and derived status; archived ones carry `archived`. */
export const listProjectOverviews = () => invoke<ProjectOverview[]>("list_project_overviews");

/** Archive or unarchive a project (#1018). Reversible; nothing else about it changes. Refresh the
 *  briefing after, so the project's deadline flags clear (or come back). */
export const setProjectArchived = (name: string, archived: boolean) =>
  invoke<void>("set_project_archived", { name, archived });

/** The names of the archived projects. */
export const listArchivedProjects = () => invoke<string[]>("list_archived_projects");

/** Set/clear a project's triage metadata (the confirm half of the AI loop, or a
 *  hand edit). Blank/omitted fields clear that attribute. */
export const setProjectMetadata = (
  name: string,
  meta: {
    deadline?: string | null;
    size?: ProjectSize;
    blockedBy?: string | null;
    /** Manual priority ("high"/"medium"/"low"); null = Auto (no tag). */
    importance?: Importance;
  },
) =>
  invoke<void>("set_project_metadata", {
    name,
    deadline: meta.deadline ?? null,
    size: meta.size ?? null,
    blockedBy: meta.blockedBy ?? null,
    importance: meta.importance ?? null,
  });

/** Ask the AI to propose triage metadata for projects, streaming each proposal.
 *  Pass `names` to scope it to specific projects (default: all). */
export function proposeProjectMetadata(
  onEvent: (event: ProjectProposalEvent) => void,
  names?: string[],
): Promise<void> {
  const channel = channelTo<ProjectProposalEvent>("propose_project_metadata", onEvent);
  return invoke<void>("propose_project_metadata", { names: names ?? null, onEvent: channel });
}

// --- Personal Assistant: project milestones (multi-deadline — card 7) ---

/** A project's milestones, resolved (calendar-linked dates synced) and date-ordered. */
export const listMilestones = (project: string) =>
  invoke<Milestone[]>("list_milestones", { project });

/** Every project's milestones, resolved — read-only, for the calendar overlay (each carries its
 *  `project_name` for click-to-open). */
export const listAllMilestones = () => invoke<Milestone[]>("list_all_milestones");

/** What the Calendar draws for mods, a group each: the Pinboard's (its own rows, or the board PM still
 *  holds), then every other installed mod that puts dates on the Calendar. A paused mod has none.
 *  Read-only, and no mod runs for it. */
/** Whose birthdays there are to draw, and which a calendar has already. */
export const calendarBirthdays = () => invoke<Birthdays>("calendar_birthdays");

/** A birthday on a calendar isn't `person`'s: PM doesn't ask that again. */
export const notTheirBirthday = (eventId: string, person: number) =>
  invoke<void>("not_their_birthday", { eventId, person });

export const calendarOverlays = () => invoke<CalendarOverlay[]>("calendar_overlays");

/** Fires in every window when {@link calendarOverlays} may answer differently: a mod published its
 *  entries, or was installed, removed, paused or resumed. */
export const onCalendarOverlaysChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("calendar://overlays-changed", () => handler());

/** The panels mods put on Focus. Read-only, and no mod runs for it. */
export const focusPanels = () => invoke<FocusModPanel[]>("focus_panels");

/** The one line along the top of Focus today, a mod's or PM's own, or null. */
export const focusStrip = () => invoke<FocusStripLine | null>("focus_strip");

/** Send the line `key` away for a week (`later`) or for good, or bring it back. Another may take its place:
 *  {@link onFocusPanelsChanged} says so. */
export const sendFocusLineAway = (key: string, going: "later" | "for_good" | "back") =>
  invoke<void>("send_focus_line_away", { key, going });

/** Suggest PM's line of the day as a task. Nothing is added before the person's yes. */
export const focusPickTask = (key: string) => invoke<AssistantProposed>("focus_pick_task", { key });

/** Fires in the main window when {@link focusPanels} or {@link focusStrip} may answer differently: a mod sent its lines, or was
 *  installed, removed, paused or resumed. */
export const onFocusPanelsChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("focus://panels-changed", () => handler());

/** Open what a line of a mod's panel stands for. `agreed` is the address of the `ask` the person said yes
 *  to. */
export const openFocusLine = (modId: string, lineId: string, agreed: string | null) =>
  invoke<FocusLineOpened>("open_focus_line", { modId, lineId, agreed });

/** Add a milestone to a project. A non-null `eventUid` makes it calendar-linked. */
export const addMilestone = (
  project: string,
  label: string,
  dueDate: string | null,
  eventUid: string | null,
) => invoke<number>("add_milestone", { project, label, dueDate, eventUid });

/** Edit a milestone's label and (for a PM-native milestone) its date. Leave `dueDate` out and the
 *  date stays as it is; `null` clears it. */
export const updateMilestone = (id: number, label: string, dueDate?: string | null) =>
  invoke<void>("update_milestone", {
    id,
    label,
    ...(dueDate !== undefined && { dueDate: { on: dueDate } }),
  });

/** Move a milestone's own date (`YYYY-MM-DD` both): a drag on the Calendar, and its Undo. Only while
 *  its date is still `from` and no calendar event gives it; otherwise it throws, nothing written. */
export const moveMilestone = (id: number, from: string, to: string) =>
  invoke<void>("move_milestone", { id, from, to });

/** Link a milestone to a calendar event (uid + cached date) or unlink it (null uid).
 *  `onlyIfLinkedTo`: only while it's still linked to that event, so an offer made a while ago never
 *  undoes a change made since; it throws when nothing was changed (the calendar's milestone move). */
export const setMilestoneEvent = (
  id: number,
  eventUid: string | null,
  cachedDate: string | null,
  onlyIfLinkedTo: string | null = null,
) => invoke<void>("set_milestone_event", { id, eventUid, cachedDate, onlyIfLinkedTo });

/** Set a milestone's progress status — the SINGLE writer for "how far along is this".
 *
 *  The backend carries `state` (met/unmet) along with it and reopens the milestone's flag whenever
 *  the status moves off `done`, so this does everything the old done tick-box did. That tick-box is
 *  gone: it and the dropdown's "Done" wrote the same fact through two commands, which is one more
 *  thing to keep in step than the feature needs. `set_milestone_state` still exists in Rust (it is
 *  the primitive `flags` asserts through), but it is deliberately NOT wrapped here — a wrapper with
 *  no caller is how the second control finds its way back. */
export const setMilestoneStatus = (id: number, status: MilestoneStatus) =>
  invoke<void>("set_milestone_status", { id, status });

/** "Not now" on a milestone's "in progress for N days": quiet for a week, or until its progress
 *  changes. */
export const quietMilestoneInProgress = (id: number) =>
  invoke<void>("quiet_milestone_in_progress", { id });

// --- Retrieval-relevance feedback (Stage-4 card 10) ---
//
// Capture only — nothing reads these signals yet. They accrue so a learned reranker has a corpus
// to train on later. An answer that retrieved nothing records nothing; the backend no-ops.

/** Rate a grounded answer, or pass null to clear the rating. */
export const rateAnswer = (messageId: number, rating: AnswerRating | null) =>
  invoke<void>("rate_answer", { messageId, rating });

/** Log that the user opened one of the sources an answer cited — an implicit relevance signal. */
export const recordCitationClick = (messageId: number, documentId: number) =>
  invoke<void>("record_citation_click", { messageId, documentId });

/** The feedback already recorded for an answer, so its controls render in the right state. */
export const answerFeedback = (messageId: number) =>
  invoke<AnswerFeedback>("answer_feedback", { messageId });

/** Delete a milestone. */
export const deleteMilestone = (id: number) => invoke<void>("delete_milestone", { id });

/** Persist a new ordering of a project's milestones (ids in display order). */
export const reorderMilestones = (project: string, orderedIds: number[]) =>
  invoke<void>("reorder_milestones", { project, orderedIds });

// --- Personal Assistant: tasks (PA-1) ---
//
// One global list with one owner (`tasks.rs`). Every surface (project page, pinboard Task list,
// Runway, calendar overlay) is a live view: it reads through `listTasks`, writes through these
// wrappers, and re-reads on `onTasksChanged`, which every write fires.

/** Every task (no project) or one project's, in the global order, links resolved. */
export const listTasks = (project?: string | null) =>
  invoke<Task[]>("list_tasks", { project: project ?? null });

/** Add a task, with the people it is for if any. A milestone link fills in the project when none is given.
 *  Resolves to the new id. */
export const addTask = (input: TaskInput, people: readonly number[] = []) =>
  invoke<number>("add_task", { ...input, ...(people.length > 0 && { people }) });

/** Who is on each task that has somebody, by the task's id: of one task, or of every one (#1506). Main
 *  window or the pop-out Calendar. */
export const peopleOnTasks = (task?: number) =>
  invoke<Record<string, TaskPerson[]>>("people_on_tasks", { task: task ?? null });

/** Put people on a task and take others off; whoever is named in neither stays. */
export const changePeopleOnTask = (
  task: number,
  add: readonly number[],
  takeOff: readonly number[],
) => invoke<void>("change_people_on_task", { task, add, takeOff });

/** The open tasks somebody is on, for their record. */
export const openTasksOfPerson = (person: number) =>
  invoke<Task[]>("open_tasks_of_person", { person });

/** Rewrite a task's editable fields (not its status: see `changeTaskStatus`). */
export const updateTask = (id: number, input: TaskInput) =>
  invoke<void>("update_task", { id, ...input });

/** Re-plan a task: its plan window, lane and parked flag. */
export const planTask = (
  id: number,
  doStart: string | null,
  doEnd: string | null,
  lane: TaskLane,
  parked: boolean,
) => invoke<void>("plan_task", { id, doStart, doEnd, lane, parked });

/** Move a task to `status`; done stamps when it was completed, anything else clears it. */
export const changeTaskStatus = (id: number, status: TaskStatus) =>
  invoke<void>("change_task_status", { id, status });

/** Put these tasks in this order, within their own places in the global order. */
export const reorderTasks = (orderedIds: number[]) => invoke<void>("reorder_tasks", { orderedIds });

/** Delete a task. */
export const deleteTask = (id: number) => invoke<void>("delete_task", { id });

/** Turn checklist lines into tasks, skipping blanks and ones already in that project. */
export const importChecklistTasks = (project: string | null, items: ChecklistItem[]) =>
  invoke<ImportResult>("import_checklist_tasks", { project, items });

/** Every task stack. */
export const listTaskStacks = () => invoke<TaskStack[]>("list_task_stacks");

/** Add a task stack. Resolves to its id. */
export const addTaskStack = (title: string, kind: TaskStackKind, note: string | null) =>
  invoke<number>("add_task_stack", { title, kind, note });

/** Rewrite a task stack. */
export const updateTaskStack = (
  id: number,
  title: string,
  kind: TaskStackKind,
  note: string | null,
) => invoke<void>("update_task_stack", { id, title, kind, note });

/** Delete a task stack. Its tasks stay, unstacked. */
export const deleteTaskStack = (id: number) => invoke<void>("delete_task_stack", { id });

/** Fire after any task or stack write, from any surface (and after a project rename, merge or
 *  delete, which re-key or unlink tasks). */
export const onTasksChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("tasks://changed", () => handler());

// --- People (Contacts, PR A) ---
//
// PM's own address book, one owner (`people/`). The People tab and the pop-out Calendar's meeting
// card read through these wrappers and re-read on `onPeopleChanged`, which every write fires. A
// read (`listPeople`, `getPerson`, `searchPeople`, `peopleGuestMatches`) or a meeting card's call (`owedMeetings`,
// `eventGuests`, and `answerMeeting`, which writes) may come from the main window or the pop-out
// Calendar; everything else is the main window's, and the backend refuses it elsewhere.

/** Whether to offer the "This is me" line, and who its picker starts on. */
export const peopleMePrompt = () => invoke<MePrompt>("people_me_prompt");

/** Say which person is the user, or (null) that nobody is. */
export const choosePeopleMe = (id: number | null) => invoke<void>("choose_people_me", { id });

/** Dismiss the "This is me" line for good. */
export const dismissPeopleMePrompt = () => invoke<void>("dismiss_people_me_prompt");

/** The People list: one filter, an optional search, one sort. Trash shows only under "Trash". */
export const listPeople = (filter: PeopleFilter, query: string | null, sort: PeopleSort) =>
  invoke<PersonRow[]>("list_people", { filter, query, sort });

/** One person with everything (also one in Trash). */
export const getPerson = (id: number) => invoke<Person>("get_person", { id });

/** The small photos of these people (at most 200), each as an address for an `<img>`. Who has none is left out. */
export const peoplePhotos = (ids: number[]) => invoke<[number, string][]>("people_photos", { ids });

/** One person's photo for their page. */
export const personPhoto = (id: number) => invoke<string | null>("person_photo", { id });

/** Add a person, with the order of their record if one was set. Resolves to their id. */
export const createPerson = (draft: PersonDraft, order?: PersonOrder) =>
  invoke<number>("create_person", { draft, order });

/** Save the whole record. Refused ("changed somewhere else") when `baseUpdatedAt` is no longer the
 *  record's `updated_at`. Without `order` the order of their record stays as it is. */
export const updatePerson = (
  id: number,
  draft: PersonDraft,
  baseUpdatedAt: string,
  order?: PersonOrder,
) => invoke<PersonSaved>("update_person", { id, draft, baseUpdatedAt, order });

/** Move people to Trash. `googleDelete` names the Google sources ticked under "Also delete them from
 *  Google Contacts"; empty when nothing is ticked. Resolves to how many moved. */
export const trashPeople = (ids: number[], googleDelete: number[] = []) =>
  invoke<number>("trash_people", { ids, googleDelete });

/** Bring people back from Trash. Resolves to how many came back. */
export const restorePeople = (ids: number[]) => invoke<number>("restore_people", { ids });

/** Delete people for good; only people already in Trash are deleted. Resolves to how many were. */
export const deletePeopleNow = (ids: number[]) => invoke<number>("delete_people_now", { ids });

/** Star or unstar people. Resolves to how many changed. */
export const starPeople = (ids: number[], starred: boolean) =>
  invoke<number>("star_people", { ids, starred });

/** Who it is time to be in touch with, the longest overdue first. Worked out on each call. */
export const peopleToReach = () => invoke<ReachOut[]>("people_to_reach");

/** Say how often to be in touch with people; null takes it off. Resolves to how many changed. */
export const keepInTouch = (ids: number[], every: TouchEvery | null) =>
  invoke<number>("keep_in_touch", { ids, every });

/** Not now: ask again about this person after `wait`. Resolves to that day, `YYYY-MM-DD`. */
export const putOffReaching = (id: number, wait: TouchEvery) =>
  invoke<string>("put_off_reaching", { id, wait });

/** Every label, the one it is under, and how many people (outside Trash) are in it, by whole name. */
export const listLabels = () => invoke<PersonLabel[]>("list_labels");

/** The relations to you in use, a list per person outside Trash who has any. */
export const listRelations = () => invoke<string[][]>("list_relations");

/** Give people a relation to you, or take it off them. Resolves to how many changed. */
export const relatePeople = (ids: number[], relation: string, on: boolean) =>
  invoke<number>("relate_people", { ids, relation, on });

/** Add a label. With a parent, `name` is its own name under it (no "/"). With none, "Friends/Hiking" goes
 *  under "Friends" if that is a label, and is an ordinary label if not. Resolves to its id. */
export const createLabel = (name: string, parentId: number | null = null) =>
  invoke<number>("create_label", { name, parentId });

/** Rename a label, and every label below it with it. For one under another, `name` is its own name; for one
 *  at the top it may put it under another, as a new label's does. */
export const renameLabel = (labelId: number, name: string) =>
  invoke<void>("rename_label", { labelId, name });

/** Put a label under another, or at the top (null). It and every label below it are renamed. */
export const moveLabel = (labelId: number, parentId: number | null) =>
  invoke<void>("move_label", { labelId, parentId });

/** What renaming, moving or deleting a label would do, before it is done. Rejects with the words the change
 *  itself would, but for a name that is taken, which is `clash`. */
export const previewLabelChange = (labelId: number, change: LabelChange) =>
  invoke<LabelChangePreview>("preview_label_change", { labelId, change });

/** Say whether people added to a label under this one get this one too. Adds nobody by itself. */
export const labelInherits = (labelId: number, on: boolean) =>
  invoke<void>("label_inherits", { labelId, on });

/** How many people are on a label below this one and not on it. */
export const countPeopleBelowLabel = (labelId: number) =>
  invoke<number>("count_people_below_label", { labelId });

/** Put everyone who is on a label below this one on it too. Resolves to who was put on which label: this one
 *  first, then any it is under that asks for its people. */
export const addPeopleBelowLabel = (labelId: number) =>
  invoke<LabelGained[]>("add_people_below_label", { labelId });

/** Delete a label; nobody is deleted with it, and the labels directly under it go up to where it was.
 *  Resolves to the token its Undo takes (none if it had gone already). */
export const deleteLabel = (labelId: number) => invoke<string | null>("delete_label", { labelId });

/** Put a label just deleted back on the people who had it, where it was, with the labels that were under it.
 *  Its list or Google label is kept where PM hadn't deleted it yet. */
export const undoDeleteLabel = (token: string) => invoke<void>("undo_delete_label", { token });

/** Put a label on people, with the labels it is under that ask for them. Resolves to how many gained it. */
export const labelPeople = (ids: number[], labelId: number) =>
  invoke<number>("label_people", { ids, labelId });

/** Take a label off people. Resolves to how many carried it. */
export const unlabelPeople = (ids: number[], labelId: number) =>
  invoke<number>("unlabel_people", { ids, labelId });

/** Link a person to a project by the name typed. Resolves to the project's own spelling. */
export const linkPersonProject = (id: number, project: string) =>
  invoke<string>("link_person_project", { id, project });

/** Unlink a person from a project. */
export const unlinkPersonProject = (id: number, project: string) =>
  invoke<void>("unlink_person_project", { id, project });

/** Find people for Ctrl K and the pickers. Never returns anyone in Trash. */
export const searchPeople = (query: string, limit: number) =>
  invoke<PersonRow[]>("search_people", { query, limit });

/** The addresses of the people whose name, nickname, former name, email or company holds `query`
 *  (two characters or more), one row per address, primary first: what the Calendar's guest field
 *  offers as you type. Never anyone in Trash or without an email; reads only. Main window or the
 *  pop-out Calendar. */
export const peopleGuestMatches = (query: string, limit: number) =>
  invoke<PeopleGuestMatch[]>("people_guest_matches", { query, limit });

/** Who to offer as guests of a meeting before anything is typed: those expected at it, then those the
 *  user meets most. Worked out from PM's calendars and People, with no model; invites nobody. Main window
 *  or the pop-out Calendar. */
export const expectedGuests = (meeting: MeetingToFill) =>
  invoke<ExpectedGuest[]>("expected_guests", { meeting });

/** Who was at the meeting a document was made from, which lasted `seconds`, as far as the calendar knows.
 *  Null when it knows nothing. For the user's own eyes. */
export const peopleAtMeeting = (document: number, seconds: number) =>
  invoke<AtMeeting | null>("people_at_meeting", { document, seconds });

/** The text an address's parts make, the way its country writes it (Rust composes it: the page never
 *  writes an address). Reads and writes nothing. */
export const composeAddress = (parts: Record<string, string>) =>
  invoke<string>("compose_address", { parts });

/** One page of a person's timeline, newest first. Pass the last page's `next` as `before` for the
 *  following page; `limit` defaults to 20 and is capped at 100. Main window only. */
export const listTimeline = (
  personId: number,
  before: TimelineCursor | null = null,
  limit?: number,
) => invoke<TimelinePage>("list_timeline", { personId, before, limit: limit ?? null });

/** Log a meeting, call, message or note naming one or more people. Never changes the people's own
 *  records, so an open editor still saves. Resolves to the entry's id. */
export const addInteraction = (draft: InteractionDraft) =>
  invoke<number>("add_interaction", { draft });

/** Save an edit over an entry: kind, date, time, note and people (its meeting link stays). */
export const updateInteraction = (id: number, draft: InteractionDraft) =>
  invoke<void>("update_interaction", { id, draft });

/** Delete an entry, for everyone it names. */
export const deleteInteraction = (id: number) => invoke<void>("delete_interaction", { id });

/** The meetings owed an answer now, newest first: recent, with other human guests, not yet
 *  answered. Worked out on each call (nothing in PM fires when an event ends); the main window and
 *  the pop-out Calendar may both ask. */
export const owedMeetings = () => invoke<OwedMeeting[]>("owed_meetings");

/** An event's guests sorted for the meeting card, the people PM knows and those it doesn't: what
 *  "Log who you met" opens on a past event that isn't on the owed list. Takes the guests the
 *  calendar showed (the user and rooms are left out); nothing is stored. Main window or the
 *  pop-out Calendar. */
export const eventGuests = (guests: Attendee[]) => invoke<EventGuests>("event_guests", { guests });

/** Answer one meeting in a single step: log who was there (a guest PM doesn't know becomes a
 *  person, anyone ticked from Trash comes back), skip it, or skip its whole series. Answering again
 *  replaces an earlier skip. `uid` is empty for an event with no iCal id, which can only be logged;
 *  `title` defaults to the mirrored event's. Main window or the pop-out Calendar. */
export const answerMeeting = (
  uid: string,
  start: string,
  people: PersonRef[],
  answer: MeetingAnswer,
  note?: string | null,
  title?: string | null,
) =>
  invoke<MeetingAnswered>("answer_meeting", {
    eventIcal: uid,
    start,
    people,
    answer,
    note: note ?? null,
    title: title ?? null,
  });

/** The possible-duplicates snapshot: pairs with why they were flagged and what differs. Built off
 *  the database guard, read on mount and again on `people://changed`. */
export const peopleDuplicatesSnapshot = () => invoke<DupesReport>("people_duplicates_snapshot");

/** What merging `from` into `into` would move, and which single-value fields differ. */
export const mergePeoplePreview = (into: number, from: number) =>
  invoke<PeopleMergePreview>("merge_people_preview", { into, from });

/** Merge `from` into `into` (who keeps their id and record). `choices` answers each field that
 *  differs; the value not chosen is dropped. Resolves with the Undo token, good for 30 seconds. */
export const mergePeople = (into: number, from: number, choices: MergeChoices) =>
  invoke<MergeDone>("merge_people", { into, from, choices });

/** Merge every listed pair that loses nothing (the backend judges each again). One Undo for all. */
export const mergeIdenticalPairs = (pairs: [number, number][]) =>
  invoke<MergeDone>("merge_identical_pairs", { pairs });

/** Take a merge back, if its Undo is still good. Resolves to how many people came back. */
export const undoMergePeople = (token: string) => invoke<number>("undo_merge_people", { token });

/** Take a merge apart, up to 30 days later: whoever was merged into `person` is there again as they were,
 *  and what was changed since stays with `person`. Resolves to the other person's id. */
export const separatePeople = (person: number, merge: number) =>
  invoke<number>("separate_people", { person, merge });

/** Say two people are not the same: the finder never offers the pair again. */
export const markPeopleDistinct = (a: number, b: number) =>
  invoke<void>("mark_people_distinct", { a, b });

/** Offer the pairs marked "not the same person" again. Resolves to how many were hidden. */
export const restorePeopleDistinct = () => invoke<number>("restore_people_distinct");

/** Pick a `.vcf` file and read what is in it, writing nothing. The backend opens the picker (the
 *  path never passes through the webview). Resolves to `null` when the picker is cancelled; refuses
 *  in plain words for a file over 128 MB. The parse is held ten minutes under `preview_id`. */
export const pickVcardAndPreview = () =>
  invoke<PeopleImportPreview | null>("pick_vcard_and_preview");

/** Import the file the last preview read, as one transaction. A stale preview (replaced, old, or
 *  from another store) refuses in plain words and writes nothing. */
export const commitVcardImport = (previewId: string, options: PeopleImportOptions) =>
  invoke<PeopleImportResult>("commit_vcard_import", { previewId, options });

/** Forget a preview whose dialog closed without importing, so the file's contacts don't stay in
 *  memory for the rest of the ten minutes. Writes nothing; an id that is already gone is fine. */
export const discardVcardPreview = (previewId: string) =>
  invoke<void>("discard_vcard_preview", { previewId });

/** Choose the zip files of a Snapchat export and read what is in them, writing nothing. PM opens the
 *  picker. Resolves to `null` when it was closed without a choice. */
export const pickSnapchatExport = () => invoke<SnapchatPreview | null>("pick_snapchat_export");

/** Bring in the ticked friends, all of them or none. */
export const addSnapchatFriends = (
  previewId: string,
  picks: ExportPick[],
  options: PeopleImportOptions,
) => invoke<PeopleImportResult>("add_snapchat_friends", { previewId, picks, options });

/** Bring in one chat as a document, or put its new messages at the end of the one it is in. */
export const addSnapchatChat = (previewId: string, n: number) =>
  invoke<ImportedChat>("add_snapchat_chat", { previewId, n });

/** Forget the export: its window is closed. */
export const discardSnapchatExport = (previewId: string) =>
  invoke<void>("discard_snapchat_export", { previewId });

/** Choose the files of a LinkedIn or Instagram export and read who is in them, writing nothing. PM opens the
 *  picker. Resolves to `null` when it was closed without a choice. */
export const pickNetworkExport = (network: PeopleNetwork) =>
  invoke<NetworkPreview | null>("pick_network_export", { network });

/** Bring in the ticked ones, all of them or none. */
export const addNetworkPeople = (
  previewId: string,
  picks: ExportPick[],
  options: PeopleImportOptions,
) => invoke<PeopleImportResult>("add_network_people", { previewId, picks, options });

/** Forget the export: its window is closed. */
export const discardNetworkExport = (previewId: string) =>
  invoke<void>("discard_network_export", { previewId });

/** Choose chats exported from WhatsApp and read what is in them, writing nothing. PM opens the picker.
 *  Resolves to `null` when it was closed without a choice. */
export const pickWhatsappChats = () => invoke<WhatsappPreview | null>("pick_whatsapp_chats");

/** Bring in one chat as a document, or put its new messages at the end of the one it is in. `people` are the
 *  places of those in it whom the person said to be the contact PM offered. */
export const addWhatsappChat = (
  previewId: string,
  n: number,
  order: WhatsappOrder,
  people: number[],
) => invoke<ImportedChat>("add_whatsapp_chat", { previewId, n, order, people });

/** Forget the chosen chats: their window is closed. */
export const discardWhatsappChats = (previewId: string) =>
  invoke<void>("discard_whatsapp_chats", { previewId });

/** Find the link in `text` and, if `ask`, ask its site what it is. Nothing is saved. */
export const readLink = (text: string, ask: boolean) =>
  invoke<ReadLink>("read_link", { text, ask });

/** Save a link as a document. A link that is saved already only takes the note. */
export const saveLink = (link: LinkToSave) => invoke<SavedLink>("save_link", { link });

/** Write people as a vCard file, with their photos if `photos`, and with `timeline` their timeline as a spreadsheet beside it. The
 *  backend opens the save dialog. Resolves to `null` when it is cancelled. */
export const exportPeople = (scope: PeopleExportScope, timeline: boolean, photos: boolean) =>
  invoke<PeopleExportDone | null>("export_people", { scope, timeline, photos });

/** These people's rows for "Copy as table", in the order asked for. */
export const peopleTableRows = (ids: number[]) =>
  invoke<PeopleTableRow[]>("people_table_rows", { ids });

/** Fire after any people write, from any surface. The People tab debounces its refetch. */
export const onPeopleChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("people://changed", () => handler());

// --- Personal Assistant: Calendar connectors (multi-provider, read-only — cards 6A/6B) ---

/** The whole calendar surface in one read: provider clients, connected accounts/subscriptions, and
 *  every registered calendar (with its selection). Migrates a legacy single-account Google connection
 *  on first call. */
export const calendarOverview = () => invoke<CalendarOverview>("calendar_overview");

/** Open an email in the mail app asking a view-only calendar's owner for edit access (C20b). PM's
 *  calendar id only; the backend decides whom to ask and what the email says. Sends nothing itself. */
export const requestCalendarAccess = (calendarId: string) =>
  invoke<AccessAsk>("request_calendar_access", { calendarId });

/** Tick/untick one calendar (by its `calendars.id`) for syncing. */
export const setCalendarSelected = (calendarId: string, selected: boolean) =>
  invoke<void>("set_calendar_selected", { calendarId, selected });

/** Mark a calendar "quiet": keep it on the Calendar tab but exclude its events from the assistant
 *  (briefing, flags/reminders, chat agenda, focus upcoming). No re-sync — events stay mirrored. */
export const setCalendarQuiet = (calendarId: string, quiet: boolean) =>
  invoke<void>("set_calendar_quiet", { calendarId, quiet });

/** Type a calendar as work or personal, or pass null to clear it. Its events inherit the typing.
 *  Nothing consumes it yet — the Work-context score and person-context flags are its first readers. */
export const setCalendarKind = (calendarId: string, kind: EventKind | null) =>
  invoke<void>("set_calendar_kind", { calendarId, kind });

/** Connect a Google Calendar account (multi-account) — opens the browser; resolves on sign-in.
 *  Pass an account's own project `clientId`/`clientSecret` to sign in with it (Advanced-Protection
 *  path), or `account` to reuse the project already saved for that account (see
 *  {@link googleSavedProjects}); omit all three to use the shared group client.
 *
 *  `adding`, here and in the other connects: an account that is linked already is refused and stays as
 *  it is. Without it, signing in to one again asks for reading only, which turns its editing off.
 *  `reconnect`: signs that linked account in again, and refuses any other. */
export const connectGoogleCalendarAccount = (
  clientId?: string,
  clientSecret?: string,
  account?: string,
  adding?: boolean,
  reconnect?: string,
) =>
  invoke<CalendarAccount>("connect_google_calendar_account", {
    clientId,
    clientSecret,
    account,
    reconnect,
    adding,
  });

/** Disconnect one Google Calendar account (by email). Names the features that still use the account,
 *  which kept PM's access at Google alive. */
export const disconnectGoogleCalendarAccount = (email: string) =>
  invoke<GoogleDisconnect>("disconnect_google_calendar_account", { email });

/** Turn on editing for a connected Google Calendar account (by its email as listed) — opens the
 *  browser for Google's consent. Resolves to the account's status: `"off"` when the "change events"
 *  box was left unticked. Main window only. */
export const enableCalendarEditing = (email: string) =>
  invoke<EditingStatus>("enable_calendar_editing", { email });

/** Ask Google for an account's calendars themselves (#1724): to make, name, colour and share them. Rejects,
 *  with nothing changed, when a box on Google's page was left unticked. */
export const allowManagingCalendars = (email: string) =>
  invoke<void>("allow_managing_calendars", { email });

/** Switch editing off (`paused`) or back on for an account that has it turned on, without asking
 *  Google. Main window only. */
export const setCalendarEditingPaused = (email: string, paused: boolean) =>
  invoke<EditingStatus>("set_calendar_editing_paused", { email, paused });

/** {@link enableCalendarEditing} for a connected Outlook calendar account: Microsoft's sign-in.
 *  Resolves to `"off"` when Microsoft held the permission to change events back. `shared`: asks for the
 *  calendars others let the account change too. Main window only. */
export const enableOutlookEditing = (email: string, shared = false) =>
  invoke<EditingStatus>("enable_outlook_editing", { email, shared });

/** {@link setCalendarEditingPaused} for an Outlook calendar account. Main window only. */
export const setOutlookEditingPaused = (email: string, paused: boolean) =>
  invoke<EditingStatus>("set_outlook_editing_paused", { email, paused });

/** Turn editing on or off for an Apple account's calendars. Apple asks for nothing more: the
 *  app-specific password PM has can change them already. Main window only. */
export const setIcloudCalendarEditing = (appleId: string, on: boolean) =>
  invoke<EditingStatus>("set_icloud_calendar_editing", { appleId, on });

// Google Contacts accounts. Every command is the main window's, and the ones that sign in or out are
// the vault owner's. The sync itself runs in Rust; the user's answers and the counts of changes
// waiting come through the wrappers further down.

/** The accounts Contacts knows: signed in, restored without a sign-in ("Reconnect"), or only kept
 *  links ("Not syncing"), each with its mode and whether PM may send for it. No network. */
export const contactsGoogleStatus = () => invoke<ContactsAccount[]>("contacts_google_status");

/** Link a Google account for Contacts, in the chosen mode — opens the browser for Google's consent
 *  (reading only). `email` is the account being reconnected, so signing in as another is refused;
 *  leave it off for a first link. `clientId` and `clientSecret` sign in through the account's own
 *  Cloud project (Advanced Protection). A read-only link turns sending off. */
export const linkGoogleContacts = (
  mode: ContactsMode,
  email?: string,
  clientId?: string,
  clientSecret?: string,
  adding?: boolean,
) =>
  invoke<LinkedContacts>("link_google_contacts", { email, mode, clientId, clientSecret, adding });

/** Ask for the sending consent: Google's "see, edit, download and permanently delete your contacts"
 *  screen, for a Keep in sync account. Resolves to the account; `sending` stays `"off"` when the
 *  "edit" box was left unticked. */
export const askContactsSendingConsent = (email: string) =>
  invoke<ContactsAccount>("ask_contacts_sending_consent", { email });

/** Switch sending off (`paused`) or back on for an account that has it turned on, without asking
 *  Google. */
export const pauseContactsSending = (email: string, paused: boolean) =>
  invoke<ContactsAccount>("pause_contacts_sending", { email, paused });

/** Switch a Keep in sync account to Copy once: the sign-in is let go, every link stays. */
export const switchContactsToCopyOnce = (email: string) =>
  invoke<GoogleDisconnect>("switch_contacts_to_copy_once", { email });

/** Stop syncing an account: the sign-in is let go and every link stays ("Not syncing"). */
export const stopContactsSyncing = (email: string) =>
  invoke<GoogleDisconnect>("stop_contacts_syncing", { email });

/** Forget this account's links: stops syncing, then deletes which Google contact each person is.
 *  No person is touched. */
export const forgetContactsLinks = (email: string) =>
  invoke<ForgotContactsLinks>("forget_contacts_links", { email });

/** Turn an account's Sync to Paused or back On, for any provider. Paused: nothing is read or
 *  sent, and everything stays. On: read at once. `holdSending` leaves sending Paused on the way back
 *  (changes waited and the user said "Not now"). */
export const pauseContactsSyncing = (
  provider: string,
  email: string,
  paused: boolean,
  holdSending = false,
) => invoke<ContactsAccount>("pause_contacts_syncing", { provider, email, paused, holdSending });

/** What an account does with its lists, for any provider. Choosing `"once"` again copies them
 *  again. A Copy once contacts account takes `"keep"` (copy the lists too) or `"off"`. `holdSending`
 *  leaves sending Paused (`"keep"` would send label changes, and the user said "Not now"). */
export const chooseContactsLists = (
  provider: string,
  email: string,
  mode: ContactsListsMode,
  holdSending = false,
) => invoke<ContactsAccount>("choose_contacts_lists", { provider, email, mode, holdSending });

// Apple (iCloud) accounts. Every command is the main window's, and the ones that sign in or out are the
// vault owner's. PM sends nothing to iCloud until its sending is turned on for the account
// (`switchIcloudContactsSending`). The app-specific password goes in as the
// argument of `linkIcloudAccount` / `relinkIcloudAccount` once and is never returned: no answer holds it,
// and the page clears its field right after the call and never stores it.

/** The Apple IDs PM has a row for, each with whether PM holds a password for it and whether it needs a
 *  new one. Reads the store and the keychain; no network. */
export const icloudAccountsStatus = () => invoke<AppleAccount[]>("icloud_accounts_status");

/** Link an Apple account for Contacts (in the chosen mode), Calendar (`calendar`), Mail (`mail`, with
 *  its address when the Apple ID isn't an iCloud Mail address itself), or several; `mode` null leaves
 *  Contacts out, `mail` null Mail. Apple is asked first; nothing is saved unless it accepts the Apple ID and
 *  app-specific password. */
export const linkIcloudAccount = (
  appleId: string,
  appSecret: string,
  mode: ContactsMode | null,
  calendar = false,
  mail: { address: string | null } | null = null,
) => invoke<LinkedApple>("link_icloud_account", { appleId, appSecret, mode, calendar, mail });

/** Reconnect an Apple account that PM already has a row for (a restored vault, a revoked password):
 *  a new app-specific password for the same Apple ID. */
export const relinkIcloudAccount = (appleId: string, appSecret: string) =>
  invoke<LinkedApple>("relink_icloud_account", { appleId, appSecret });

/** Turn Calendar on for an Apple account already linked, with the password PM holds. Its calendars
 *  are listed, ticked; follow with `syncCalendar` for their events. */
export const turnOnIcloudCalendar = (appleId: string) =>
  invoke<WithHeld<{ apple: AppleAccount }>>("turn_on_icloud_calendar", { appleId });

/** Turn Mail on for an Apple account already linked, with the password PM holds. `address` is its iCloud
 *  Mail address when the Apple ID isn't one. PM starts reading it by itself. */
export const turnOnIcloudMail = (appleId: string, address: string | null) =>
  invoke<WithHeld<{ apple: AppleAccount }>>("turn_on_icloud_mail", { appleId, address });

/** Take PM's copy of an Apple account's mail away. Nothing in the mailbox changes. */
export const removeIcloudMail = (appleId: string) =>
  invoke<AppleRelease>("remove_icloud_mail", { appleId });

/** Link several things of a Google account with one sign-in in the browser, each with the right to change
 *  things there. `email` names an account PM knows, so signing in as another is refused; a Client ID and
 *  secret sign in through that account's own project. One that can't be linked leaves the others linked.
 *  Follow with `syncCalendar` for the events. */
export const linkGoogleEverything = (
  services: AccountService[],
  o: { email?: string; clientId?: string; clientSecret?: string } = {},
) => invoke<LinkedEverything>("link_google_everything", { services, ...o });

/** The same for a Microsoft account. */
export const linkMicrosoftEverything = (services: AccountService[], email?: string) =>
  invoke<LinkedEverything>("link_microsoft_everything", { services, email });

/** The Google and Microsoft accounts that don't let PM do everything yet. No network. */
export const accountsNotEverything = () => invoke<AccountLeft[]>("accounts_not_everything");

/** Read a Google account's mail, after its sign-in in the browser. `reconnect` names an account PM knows,
 *  so signing in as another is refused; a Client ID and secret, or `projectOf` (an account whose own
 *  project is saved), sign in through that account's own project. `filing` asks Google to let PM move the
 *  mail of `reconnect` too, `sending` to let it send, and `rules` to let it make filters. Answers with the
 *  address. */
export const linkGoogleMail = (o: {
  reconnect?: string;
  clientId?: string;
  clientSecret?: string;
  projectOf?: string;
  filing?: boolean;
  sending?: boolean;
  rules?: boolean;
  adding?: boolean;
}) => invoke<string>("link_google_mail", o);

/** Take PM's copy of a Google account's mail away, and its sign-in. Nothing in the mailbox changes. */
export const unlinkGoogleMail = (email: string) =>
  invoke<GoogleDisconnect>("unlink_google_mail", { email });

/** The Google accounts answers may search at Google itself, and whether they do. No network. */
export const googleLiveStatus = () => invoke<GoogleLiveStatus>("google_live_status");

export const setGoogleLive = (on: boolean) => invoke<void>("set_google_live", { on });

/** Link one, after its sign-in in the browser. `parts` is all that may be searched from then on. The Client
 *  ID and secret are wanted until they are saved. `reconnect` names an account that is linked already.
 *  Answers with the address. */
export const linkGoogleLive = (o: {
  parts: GoogleLivePart[];
  clientId?: string;
  clientSecret?: string;
  reconnect?: string;
}) => invoke<string>("link_google_live", o);

/** Search one part of the account once: fails with what Google says is missing. */
export const checkGoogleLive = (email: string, part: GoogleLivePart) =>
  invoke<void>("check_google_live", { email, part });

/** Stop searching one part of an account, but for the last. */
export const leaveOutGoogleLive = (email: string, part: GoogleLivePart) =>
  invoke<void>("leave_out_google_live", { email, part });

export const unlinkGoogleLive = (email: string) =>
  invoke<GoogleDisconnect>("unlink_google_live", { email });

/** Read a Google account's Google Health, after its sign-in in the browser. `reconnect` names an account PM
 *  knows, so signing in as another is refused; the project works as in `linkGoogleMail`. Answers with the
 *  address. */
export const linkGoogleHealth = (o: {
  reconnect?: string;
  clientId?: string;
  clientSecret?: string;
  projectOf?: string;
  adding?: boolean;
}) => invoke<string>("link_google_health", o);

/** Take away PM's Google Health sign-in for an account and all PM read with it. */
export const unlinkGoogleHealth = (email: string) =>
  invoke<GoogleDisconnect>("unlink_google_health", { email });

export const googleHealthAccounts = () => invoke<HealthAccount[]>("google_health_accounts");

/** Read one account's Google Health now, or every one's. Answers when it is read. */
export const syncGoogleHealth = (email?: string) => invoke<void>("sync_google_health", { email });

/** What export files from Strava, Whoop, Google Fit, Fitbit or Daylio hold, by service. Keeps nothing. */
export const previewHealthFiles = (paths: string[]) =>
  invoke<HealthFile[]>("preview_health_files", { paths });

/** Keep what those files hold. The same again changes nothing. With `keepFiles` PM keeps the files too,
 *  encrypted. `moods` says which step each mood is, for those the person answered. */
export const importHealthFiles = (
  paths: string[],
  keepFiles: boolean,
  moods: { name: string; step: number }[],
) => invoke<HealthFile[]>("import_health_files", { paths, keepFiles, moods });

/** The export files PM keeps, the newest first. */
export const keptHealthFiles = () => invoke<KeptHealthFile[]>("kept_health_files");

/** Read a kept one once more, for what a newer PM finds in it. */
export const readKeptHealthFile = (id: string) =>
  invoke<HealthFile[]>("read_kept_health_file", { id });

/** Save a kept one as the ordinary file `path`. */
export const saveKeptHealthFile = (id: string, path: string) =>
  invoke<void>("save_kept_health_file", { id, path });

/** Delete a kept one. What was read from it stays. */
export const deleteKeptHealthFile = (id: string) => invoke<void>("delete_kept_health_file", { id });

/** What PM has from such files. */
export const healthFiles = () => invoke<HealthHeld[]>("health_files");

/** Each day with a mood and the average of them, for the calendar: no name, no note. */
export const moodDays = () => invoke<MoodDay[]>("mood_days");

/** What a day can be given in the Moods tab. */
export const moodDiary = () => invoke<MoodDiary>("mood_diary");

/** The entries from the day `from` up to `to`, which isn't in them. 400 days at most. */
export const moodEntries = (from: string, to: string) =>
  invoke<MoodEntry[]>("mood_entries", { from, to });

/** Keeps an entry, a new one or a changed one, and answers with its id. */
export const saveMood = (entry: MoodDraft) => invoke<string>("save_mood", { entry });

export const deleteMood = (id: string) => invoke<void>("delete_mood", { id });

export const changeMoodChoices = (change: MoodChange) =>
  invoke<MoodDiary>("change_mood_choices", { change });

/** Makes the activities and words from another app the ones to pick in PM. With `only`, without those that PM
 *  came with. */
export const takeOverMoods = (only: boolean) => invoke<MoodDiary>("take_over_moods", { only });

/** When PM asks how the day was, "HH:MM". Null while it doesn't. */
export const moodReminder = () => invoke<string | null>("mood_reminder");
export const setMoodReminder = (at: string | null) => invoke<void>("set_mood_reminder", { at });

/** The day without a mood that PM may ask about now. Null when there is nothing to ask. */
export const moodQuestion = () => invoke<MoodQuestion | null>("mood_question");
export const answerMoodQuestion = (day: string, step: number) =>
  invoke<void>("answer_mood_question", { day, step });
/** Takes the small window with the question away: `later` brings it back in an hour. */
export const closeMoodQuestion = (later: boolean) => invoke<void>("close_mood_question", { later });

/** Takes out what came from one service's files, and the files of it that PM keeps. */
export const removeHealthFiles = (kind: HealthSource) =>
  invoke<void>("remove_health_files", { kind });

/** What PM is doing with a Notion export, and what came of the last one. */
export const notionStatus = () => invoke<NotionStatus>("notion_status");

/** Choose an export, as zips or as a folder, and begin to read it. PM opens the picker. False: closed without a
 *  choice. */
export const pickNotionExport = (folder: boolean) =>
  invoke<boolean>("pick_notion_export", { folder });

/** Bring these pages of an export and everything in them. It goes on by itself. */
export const bringFromNotion = (id: string, pages: number[]) =>
  invoke<void>("bring_from_notion", { export: id, pages });

/** End what PM is doing with the export. What came stays. */
export const stopNotion = () => invoke<void>("stop_notion");

/** The window was closed: forget the export, unless its pages are on their way. */
export const discardNotionExport = () => invoke<void>("discard_notion_export");

/** Ask where files go that aren't pictures. False: closed without a choice. */
export const chooseNotionFolder = () => invoke<boolean>("choose_notion_folder");

/** Fires while PM reads an export or brings its pages over, and when it ends. */
export const onNotionChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("notion://changed", () => handler());

/** The document behind a link of PM's (`./doc-….md`), by the name in it. Null: it isn't there. */
export const documentByLink = (name: string) => invoke<number | null>("document_by_link", { name });

/** Fires when PM has read health data, or begins or ends reading it. */
export const onHealthChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("health-changed", () => handler());

/** Read a Microsoft account's mail, after its sign-in in the browser. `reconnect` names an account PM
 *  knows, so signing in as another is refused. `filing` asks Microsoft to let PM move its mail too, `sending`
 *  to send from it, and `rules` to make rules there. Answers with the address. */
export const linkOutlookMail = (o: {
  reconnect?: string;
  filing?: boolean;
  sending?: boolean;
  rules?: boolean;
  adding?: boolean;
}) => invoke<string>("link_outlook_mail", o);

/** Take PM's copy of a Microsoft account's mail away, and its sign-in. Nothing in the mailbox changes. */
export const unlinkOutlookMail = (email: string) => invoke<void>("unlink_outlook_mail", { email });

/** The mail server behind an address at any other provider. It asks the address's own domain only, and takes
 *  no password. Rejects with what to do instead for a provider that has a sign-in of its own, or none. */
export const findMailServer = (address: string) =>
  invoke<MailServerFound>("find_mail_server", { address });

/** Read a mailbox on a server the person named: asked first, and kept only if it lets PM in. Again with a
 *  new password for one PM has. `name` empty is the address. Answers with the address. */
export const linkServerMail = (address: string, server: string, name: string, appSecret: string) =>
  invoke<string>("link_server_mail", { address, server, name, appSecret });

/** The server for sending of such a mailbox, as it would be typed. PM looks beside the server it reads from
 *  and at the address's own domain, without the password. Null when none answers. */
export const findSendingServer = (sourceId: string) =>
  invoke<string | null>("find_sending_server", { sourceId });

/** Let PM send from such a mailbox by this server, which is given the mailbox's password and asked whether it
 *  takes it. No mail goes out. `letMailSend` turns it off again. */
export const letServerSend = (sourceId: string, server: string) =>
  invoke<void>("let_server_send", { sourceId, server });

/** Take PM's copy of such a mailbox away, and its password. Nothing in the mailbox changes. */
export const unlinkServerMail = (address: string) =>
  invoke<void>("unlink_server_mail", { address });

// Mail. The main window's and the vault owner's. Only the three under "Filing" change a mailbox, and only
// `sendMailDraft` sends a mail.

/** The linked mailboxes with their folders, and what PM is doing with each. No network. */
export const mailOverview = () => invoke<MailAccount[]>("mail_overview");

/** A page of mail, newest first. `words` are looked for on this computer only. */
export const listMail = (wanted: {
  scope: MailScope;
  words?: string;
  unread_only?: boolean;
  /** The mails of one conversation in one row. */
  stacked?: boolean;
  after?: MailAfter | null;
}) => invoke<MailPage>("list_mail", { wanted });

/** Open a mail: PM remembers that it was. A text PM doesn't keep is asked of the server. */
export const openMail = (id: number) => invoke<OpenedMail>("open_mail", { id });

/** How a mail looks, made safe, with the pictures that came in it. Null for one that is only words. */
export const mailPage = (id: number) => invoke<MailLook | null>("mail_page", { id });

/** Which of these hosts are written to be taken for another site, each with that site. Compared on this
 *  computer, with no lookup online. */
export const mailLookalikes = (hosts: readonly string[]) =>
  invoke<Record<string, string>>("mail_lookalikes", { hosts });

/** One of its pictures from the web, by its number. Only once the person asked to see them. Null when it
 *  can't be had. */
export const mailWebPicture = (id: number, number: number) =>
  invoke<string | null>("mail_web_picture", { id, number });

/** Always show the web pictures of whoever sent this mail, or ask again from now on. */
export const showPicturesFrom = (id: number, always: boolean) =>
  invoke<void>("show_pictures_from", { id, always });

/** Save a file that came with a mail, by its place in the mail's list, where the person says. The name it
 *  has there, or null when they changed their mind. PM never opens it. */
export const saveMailFile = (mail: number, file: number) =>
  invoke<string | null>("save_mail_file", { mail, file });

/** The lists PM keeps itself: who waits for whom, newsletters, and the person's tags. No network. */
export const mailLists = () => invoke<MailLists>("mail_lists");

/** Say that nobody waits in this mail's conversation, until a newer mail comes in it, or take that back. */
export const putMailWaiting = (id: number, waiting: boolean) =>
  invoke<void>("put_mail_waiting", { id, waiting });

/** The mail under today's plan; null where it is switched off or the assistant may read no account. */
export const mailToday = () => invoke<MailToday | null>("mail_today");

/** {@link putMailWaiting} for a mail named there, which the small briefing window may say too. */
export const settleMailToday = (id: number, waiting: boolean) =>
  invoke<void>("settle_mail_today", { id, waiting });

/** Make a tag, or find the one of that name. Tags are PM's own: no mailbox hears of them. */
export const makeMailTag = (name: string) => invoke<MailTag>("make_mail_tag", { name });

/** Put a tag on mails, or take it off. */
export const putMailTag = (ids: number[], tag: number, on: boolean) =>
  invoke<void>("put_mail_tag", { ids, tag, on });

export const renameMailTag = (tag: number, name: string) =>
  invoke<void>("rename_mail_tag", { tag, name });

/** Take a tag off every mail and forget it. The mail stays. */
export const deleteMailTag = (tag: number) => invoke<void>("delete_mail_tag", { tag });

export const mailRules = () => invoke<MailRule[]>("mail_rules");

/** The mail of an inbox that came more than `days` days ago, in piles. Nothing moves. */
export const mailTidyPiles = (sourceId: string, days: number) =>
  invoke<MailPiles>("mail_tidy_piles", { sourceId, days });

/** The mails of an open pile, at most a hundred at a time. */
export const mailTidyMails = (ids: number[]) => invoke<MailGlimpse[]>("mail_tidy_mails", { ids });

/** The piles that are moving, and those that were moved lately. */
export const mailTidyMoves = () => invoke<MailMove[]>("mail_tidy_moves");

/** Leave a pile alone, or show it again. */
export const leaveMailPile = (sourceId: string, who: string, left: boolean) =>
  invoke<void>("leave_mail_pile", { sourceId, who, left });

/** The person says yes to a pile: PM moves it from now on, in parts, also after it was closed. */
export const moveMailPile = (yes: MailPileYes) => invoke<void>("move_mail_pile", { yes });

export const sayToMailMove = (id: number, saying: "stop" | "go_on" | "take_back" | "close") =>
  invoke<void>("say_to_mail_move", { id, say: saying });

/** Read a rule out of the person's words. A model sees the words, and no mail. */
export const mailRuleFromWords = (words: string) =>
  invoke<MailRuleWords>("mail_rule_from_words", { words });

/** The rules an account has in Gmail or Outlook that weren't made in PM. One of PM's own that is gone there
 *  is switched off in `mailRules`. */
export const mailRulesThere = (sourceId: string) =>
  invoke<MailRuleThere[]>("mail_rules_there", { sourceId });

/** Which mail that is here now a rule would have caught, in PM or at its provider. No network. */
export const mailRuleWouldCatch = (sourceId: string, when: MailRuleWhen, atProvider: boolean) =>
  invoke<MailRuleCaught>("mail_rule_would_catch", { sourceId, when, atProvider });

/** Keep a rule the person said yes to, and make it at the provider when it runs there. `now` also carries it
 *  out on the mail in the inbox. */
export const saveMailRule = (id: number | null, rule: MailRuleDraft, now: boolean) =>
  invoke<{ id: number; filed: MailFiled | null }>("save_mail_rule", { id, rule, now });

export const turnMailRule = (id: number, on: boolean) => invoke<void>("turn_mail_rule", { id, on });

/** Forget a rule. The mail it moved stays where it is. */
export const deleteMailRule = (id: number) => invoke<void>("delete_mail_rule", { id });

/** Say that mails were read, or mark them unread. Their mailbox is told after, where PM may
 *  ({@link MailAccount.can_mark}). */
export const markMailOpened = (ids: number[], opened: boolean) =>
  invoke<void>("mark_mail_opened", { ids, opened });

// Filing: each is a press of the person's.

/** Move mails to folders of their account. A mail read in PM is marked read on the way. */
export const fileMail = (mails: MailToFile[]) => invoke<MailFiled>("file_mail", { mails });

/** Move mails to the bin of their account. {@link undoMailFiling} takes them out again. */
export const binMail = (mails: number[]) => invoke<MailFiled>("bin_mail", { mails });

/** Put back what one press moved. */
export const undoMailFiling = (press: number) => invoke<MailFiled>("undo_mail_filing", { press });

/** Make a folder in an account, or find the one that is called this. Gives back its id. */
export const makeMailFolder = (sourceId: string, name: string) =>
  invoke<number>("make_mail_folder", { sourceId, name });

/** The folder PM expects each of these mails in, by id. Counted on this computer. */
export const expectedMailFolders = (ids: number[]) =>
  invoke<Record<number, MailExpected>>("expected_mail_folders", { ids });

/** The mail in the inboxes that was read and has a folder PM expects, newest first. */
export const mailReadyToFile = () => invoke<MailReady[]>("mail_ready_to_file");

// Writing and sending. A draft is in PM only. Sending takes two presses: `lookAtMailDraft` says exactly
// what would go out, and `sendMailDraft` sends that and nothing else.

/** Every mail being written, or that PM isn't sure went out. */
export const mailDrafts = () => invoke<MailDraft[]>("mail_drafts");

/** Start a mail: a new one from `sourceId`, or one about the mail `about`, from the account it came to. */
export const startMailDraft = (o: { kind: MailDraftKind; sourceId?: string; about?: number }) =>
  invoke<MailDraft>("start_mail_draft", o);

/** Keep what was changed in a draft. */
export const saveMailDraft = (id: number, edit: MailDraftEdit) =>
  invoke<MailDraft>("save_mail_draft", { id, edit });

/** Throw a draft away. */
export const discardMailDraft = (id: number) => invoke<void>("discard_mail_draft", { id });

/** What would go out now: from whom, to everybody by name, and every word. Sends nothing. */
export const lookAtMailDraft = (id: number) => invoke<MailLookOver>("look_at_mail_draft", { id });

/** Send a draft as the person was shown it. One that changed since isn't sent. */
export const sendMailDraft = (id: number, seal: string) =>
  invoke<MailSendOutcome>("send_mail_draft", { id, seal });

/** Let the person pick files to go along with a draft. Null when they changed their mind. */
export const attachToMailDraft = (id: number) =>
  invoke<MailDraft | null>("attach_to_mail_draft", { id });

/** Fetch the files of the mail that a draft hands on, so that they go along. */
export const bringMailFiles = (id: number) => invoke<MailDraft>("bring_mail_files", { id });

/** Leave a file out of a draft again. The file itself stays where it is. */
export const dropMailDraftFile = (id: number, file: number) =>
  invoke<MailDraft>("drop_mail_draft_file", { id, file });

/** Say whether a mail PM isn't sure of went out. */
export const decideMailDraft = (id: number, went: boolean) =>
  invoke<void>("decide_mail_draft", { id, went });

/** Let PM send from an account, or not any more. Gmail and Outlook are turned on by their own sign-in
 *  (`linkGoogleMail`, `linkOutlookMail`). */
export const letMailSend = (sourceId: string, on: boolean) =>
  invoke<void>("let_mail_send", { sourceId, on });

/** Let the assistant read an account's mail when it is asked to write one, or not any more. */
export const letAssistantReadMail = (sourceId: string, reads: boolean) =>
  invoke<void>("let_assistant_read_mail", { sourceId, reads });

/** Have the assistant write a draft's text, or change it, as `words` say. The draft stays as it is: the
 *  page puts the text in. Null when it was stopped. */
export const helpWriteMail = (id: number, words: string) =>
  invoke<MailWritten | null>("help_write_mail", { id, words });
export const stopMailWriting = () => invoke<void>("stop_mail_writing");

/** Whom a line from the Focus box means ("reply to Ann that Thursday works"). No model is asked. */
export const mailForWords = (words: string) => invoke<MailForWords>("mail_for_words", { words });

/** People the person wrote to before whose name or address has these words, the most written to first. */
export const mailPeople = (words: string) => invoke<MailParty[]>("mail_people", { words });

/** A page of the mail with somebody, newest first, for their page in People. Empty while that is off. */
export const mailWithPerson = (person: number, after: MailAfter | null) =>
  invoke<MailWithPerson>("mail_with_person", { person, after });

/** Show mail on people's pages, or not: one switch for all of them. */
export const showMailWithPeople = (shown: boolean) =>
  invoke<void>("show_mail_with_people", { shown });

/** Whom the person writes to and doesn't have in People, looked up in the mail PM has. Nothing is kept of it. */
export const peopleWrittenTo = () => invoke<WrittenTo>("people_written_to");

/** Save these as contacts, or their address with the contact they are: all of them or none. */
export const addPeopleWrittenTo = (picks: WrittenToPick[]) =>
  invoke<PeopleImportResult>("add_people_written_to", { picks });

/** Look for new mail now, in the background. */
export const syncMailNow = () => invoke<void>("sync_mail_now");

/** Look for new mail in one mailbox, and answer when that is done. How it went is in `mailOverview`. */
export const syncMailbox = (sourceId: string) => invoke<void>("sync_mailbox", { sourceId });

/** The Mail tab opened or the window came back: look for new mail, at most once a minute. */
export const syncMailIfDue = () => invoke<void>("sync_mail_if_due");

/** Fires when PM's copy of the mail, or what PM is doing with it, changed. */
export const onMailChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("mail://changed", () => handler());

/** Add Contacts, in the chosen mode, to an Apple account whose password PM already holds. */
export const addIcloudContacts = (appleId: string, mode: ContactsMode) =>
  invoke<WithHeld<LinkedApple>>("add_icloud_contacts", { appleId, mode });

/** Remove an Apple account's calendars from PM. Nothing changes in iCloud. */
export const removeIcloudCalendars = (appleId: string) =>
  invoke<AppleRelease>("remove_icloud_calendars", { appleId });

/** Stop an Apple account's Contacts: every link stays ("Not syncing"). PM's copy of the password goes
 *  unless another iCloud service of the Apple ID uses it. */
export const stopIcloudContacts = (appleId: string) =>
  invoke<AppleRelease>("stop_icloud_contacts", { appleId });

/** Unlink the Apple account: its rows, settings and PM's copy of the password. People and links stay. */
export const unlinkIcloudAccount = (appleId: string) =>
  invoke<AppleRelease>("unlink_icloud_account", { appleId });

/** Forget an Apple account's links: it stops syncing first, then the links go. Nobody is deleted. */
export const forgetIcloudContactsLinks = (appleId: string) =>
  invoke<ForgotAppleLinks>("forget_icloud_contacts_links", { appleId });

/** Switch an Apple account from Keep in sync to Copy once: PM's copy of the password goes, links stay. */
export const switchIcloudContactsToCopyOnce = (appleId: string) =>
  invoke<AppleRelease>("switch_icloud_contacts_to_copy_once", { appleId });

/** Turn sending PM's changes to an account's iCloud contacts on, or off again. PM's own switch: Apple is
 *  asked nothing. Ask `contactsWaitingChanges` first, and the user when anything waits. */
export const switchIcloudContactsSending = (appleId: string, on: boolean) =>
  invoke<ContactsAccount>("switch_icloud_contacts_sending", { appleId, on });

/** Read one Apple account's contacts now, and answer with the sync state it left. */
export const syncIcloudContactsNow = (appleId: string) =>
  invoke<ContactsSyncStatus[]>("sync_icloud_contacts_now", { appleId });

// Outlook contacts (Microsoft 365 and personal Microsoft accounts). PM only reads them, so there is
// nothing here that sends. Pausing and the categories choice are the shared `pauseContactsSyncing` and
// `chooseContactsLists`. Microsoft has no call that takes a permission back: letting go deletes PM's copy
// of the sign-in, and the page says where to remove PM at Microsoft.

/** Link a Microsoft account for Contacts, in the chosen mode: opens the browser for Microsoft's sign-in
 *  (reading only). `email` is the account being reconnected, so signing in as another is refused. */
export const linkOutlookContacts = (mode: ContactsMode, email?: string, adding?: boolean) =>
  invoke<ContactsAccount>("link_outlook_contacts", { email, mode, adding });

/** Switch an Outlook account from Keep in sync to Copy once: the sign-in goes, every link stays. */
export const switchOutlookContactsToCopyOnce = (email: string) =>
  invoke<void>("switch_outlook_contacts_to_copy_once", { email });

/** Stop syncing an Outlook account: the sign-in goes and every link stays ("Not syncing"). */
export const stopOutlookContacts = (email: string) =>
  invoke<void>("stop_outlook_contacts", { email });

/** Forget an Outlook account's links: it stops syncing first, then the links go. Nobody is deleted.
 *  Resolves to how many links went. */
export const forgetOutlookContactsLinks = (email: string) =>
  invoke<{ people: number; labels: number }>("forget_outlook_contacts_links", { email });

/** Read one Outlook account's contacts now, and answer with the sync state it left. */
export const syncOutlookContactsNow = (email: string) =>
  invoke<ContactsSyncStatus[]>("sync_outlook_contacts_now", { email });

/** Every account's sync state: mode, last synced, signed out, changes to check, offline or backing
 *  off. Reads the store and what the sync remembers; no network. Main window only. */
export const contactsSyncStatus = () => invoke<ContactsSyncStatus[]>("contacts_sync_status");

/** Read from Google now (one account, or every one), and answer with the state it left, after a
 *  pass that is already running. Main window only. */
export const syncContactsNow = (email?: string) =>
  invoke<ContactsSyncStatus[]>("sync_contacts_now", { email });

/** The People tab opened or the window gained focus: read what is due, in the background, at most
 *  once a minute. Answers at once. Main window only. */
export const syncContactsIfDue = () => invoke<void>("sync_contacts_if_due");

/** What waits for the user: fields both sides changed, people deleted in Google Contacts, and
 *  labels deleted or renamed onto another label's name in Google. Main window only. */
export const listContactsChangesToCheck = () =>
  invoke<ContactChange[]>("list_contacts_changes_to_check");

/** Which of PM, Google and iCloud each thing of a person is in, by what PM and each account last agreed
 *  on. Without a person, only the linked accounts and what each has no place for. Reads the store and
 *  hands over no contact value; no network. Main window only. */
export const contactsStoredWhere = (personId: number | null) =>
  invoke<StoredWhere>("contacts_stored_where", { personId });

// What PM sends to Google and iCloud Contacts, and the user's answers about it (I-40). Each only queues
// work in the store: the outbound pass sends it when the account is sending. These wrappers are importable
// from one hook only (`useContactsWrites.ts`; ESLint's CONTACTS_WRITES and the contacts write
// fence). Main window only.

/** How many changes (and deletes among them) wait to be sent for an account: turning sending on
 *  with any waiting asks first, and the confirm counts the deletes. `listsKept` asks what would wait
 *  if the account's lists were kept in sync from now on, before that is chosen. For either provider. */
export const contactsWaitingChanges = (provider: string, email: string, listsKept = false) =>
  invoke<ContactsWaitingChanges>("contacts_waiting_changes", { provider, email, listsKept });

/** Answer a "same field changed" question: Keep PM's, Use Google's, or Keep both. */
export const answerContactsConflict = (
  sourceId: number,
  which: ContactConflictRef,
  answer: ContactConflictAnswer,
) => invoke<void>("answer_contacts_conflict", { sourceId, which, answer });

/** Answer "this contact was deleted in Google Contacts": Keep in PM only, Move to Trash, or Add
 *  back to Google (an account that is sending). */
export const answerContactsDeleted = (sourceId: number, answer: ContactDeletedAnswer) =>
  invoke<void>("answer_contacts_deleted", { sourceId, answer });

/** Answer "this contact changed after you deleted them in PM", for either provider: delete it there
 *  anyway (an account that is sending; PM reads it once more first), or keep it there. */
export const answerContactsChangedDelete = (sourceId: number, answer: ContactChangedDeleteAnswer) =>
  invoke<void>("answer_contacts_changed_delete", { sourceId, answer });

/** Answer "this list changed after you deleted its label in PM", for an iCloud list (`list`, as the
 *  question names it): delete it there anyway (an account that is sending; PM reads it once more
 *  first), or keep it, when it comes back as a label. */
export const answerContactsChangedListDelete = (
  provider: string,
  email: string,
  list: string,
  answer: ContactChangedDeleteAnswer,
) => invoke<void>("answer_contacts_changed_list_delete", { provider, email, list, answer });

/** The user has read that PM can't change this label's iCloud list (`list_unwritable`): what they
 *  change about the label stays in PM, and they aren't told again. */
export const answerContactsUnwritableList = (provider: string, email: string, labelId: number) =>
  invoke<void>("answer_contacts_unwritable_list", { provider, email, labelId });

/** Answer "the label X was deleted in Google Contacts". */
export const answerContactsLabelDeleted = (
  provider: string,
  email: string,
  labelId: number,
  answer: ContactLabelDeletedAnswer,
) => invoke<void>("answer_contacts_label_deleted", { provider, email, labelId, answer });

/** Answer "{google name} is already a label in PM": keep PM's name, or merge them. */
export const answerContactsLabelCollision = (
  provider: string,
  email: string,
  labelId: number,
  answer: ContactLabelCollisionAnswer,
) => invoke<void>("answer_contacts_label_collision", { provider, email, labelId, answer });

/** Switch "In Google Contacts" for one person on one account; off may also delete the contact at
 *  Google (the tick). `sourceId` is the link whose row was used, since a person can have two contacts
 *  there; null where they have none. Switching on is for an account that is sending. */
export const switchPersonInGoogle = (
  personId: number,
  email: string,
  sourceId: number | null,
  on: boolean,
  deleteInGoogle: boolean,
) => invoke<void>("switch_person_in_google", { personId, email, sourceId, on, deleteInGoogle });

/** Add people to Google Contacts ("Also add to Google"): a waiting create each. Returns how many. */
export const addPeopleToGoogle = (ids: number[], email: string) =>
  invoke<number>("add_people_to_google", { ids, email });

/** {@link switchPersonInGoogle} for an iCloud account: "In iCloud Contacts". */
export const switchPersonInIcloud = (
  personId: number,
  email: string,
  sourceId: number | null,
  on: boolean,
  deleteInIcloud: boolean,
) => invoke<void>("switch_person_in_icloud", { personId, email, sourceId, on, deleteInIcloud });

/** {@link addPeopleToGoogle} for an iCloud account. */
export const addPeopleToIcloud = (ids: number[], email: string) =>
  invoke<number>("add_people_to_icloud", { ids, email });

/** Send a create again, once, after Google never showed it (Retry). */
export const retryGoogleCreate = (sourceId: number) =>
  invoke<void>("retry_google_create", { sourceId });

/** The accounts a label is a group in, and whether each is sending (the label-delete confirm). */
export const googleAccountsOfLabel = (labelId: number) =>
  invoke<LabelGoogleAccount[]>("google_accounts_of_label", { labelId });

/** Connect an Outlook / Microsoft 365 calendar account (Graph OAuth) — opens the browser. */
export const connectOutlookCalendar = (adding?: boolean, reconnect?: string) =>
  invoke<CalendarAccount>("connect_outlook_calendar", { reconnect, adding });

/** Disconnect one Outlook calendar account (by email). */
export const disconnectOutlookCalendar = (email: string) =>
  invoke<void>("disconnect_outlook_calendar", { email });

// iCal subscriptions — the no-OAuth path (works under Advanced Protection).

/** Subscribed feeds (without their secret URLs). */
export const listIcsFeeds = () => invoke<IcsFeedInfo[]>("list_ics_feeds");

/** Add an iCal subscription and sync it. `provider` tags it; the backend refuses any other tag, so a
 *  subscription can never pass for a signed-in Google or Microsoft account. */
export const addIcsFeed = (label: string, url: string, provider?: "apple" | "outlook" | "other") =>
  invoke<void>("add_ics_feed", { label, url, provider });

/** Remove a feed and its synced events. */
export const removeIcsFeed = (id: string) => invoke<void>("remove_ics_feed", { id });

/** The subscriptions showing the same events as a linked iCloud calendar. Reads PM's own copy; no
 *  network, and nothing is removed. */
export const listDuplicateFeeds = () => invoke<FeedDuplicate[]>("list_duplicate_feeds");

/** Save the user's BYO Google "Desktop app" client credentials (keychain only). */
export const setGoogleClient = (clientId: string, clientSecret: string) =>
  invoke<void>("set_google_client", { clientId, clientSecret });

/** Forget the Google client credentials (also disconnects every Google service + clears the mirror). */
export const clearGoogleClient = () => invoke<void>("clear_google_client");

/** The Google accounts PM already holds an own Cloud project for (Advanced Protection), so another
 *  Google service can connect them without the project being pasted again. Emails only. */
export const googleSavedProjects = () => invoke<string[]>("google_saved_projects");

/** Pull events from every selected calendar (all providers) into the local mirror; returns the count.
 *  With `sources` (accounts and calendar links, by source id), only from those. */
export const syncCalendar = (sources?: string[]) =>
  invoke<number>("sync_calendar", { sources: sources ?? null });

/** Ask Google which of PM's Google calendars changed since the last look, and fetch only those
 *  again: the cheap check run every ~30 s while PM is on screen. Skips (returns at once) while a
 *  sync is running, or within 10 s of the last check. */
export const checkGoogleCalendars = () => invoke<CalendarCheck>("check_google_calendars");

/** The same for iCloud calendars, every 2 minutes: one request per Apple account, and only a calendar
 *  that moved is read again. Skips while a sync is running, or within 30 s of the last check. */
export const checkIcloudCalendars = () => invoke<CalendarCheck>("check_icloud_calendars");

/** Upcoming events in the mirror, for the focus-view agenda. Each carries `ended`: the agenda widens
 *  the strict gate to also list events that finished earlier today so the view can grey them. */
export const listCalendarEvents = () => invoke<AgendaEvent[]>("list_calendar_events");

/** One event by its id, with what may be done to it; null once it is gone. */
export const calendarEvent = (id: string) => invoke<CalendarEvent | null>("calendar_event", { id });

/** Mirrored events touching `[from, to)` (ISO instants; either left out is open), for the unified
 *  calendar view (card 8) and the pickers that list events. PM keeps every event (#1047), so a view
 *  asks for the months around what it shows rather than for everything. `uid` narrows it to one
 *  event's occurrences (a task's linked event, however old). The client still filters to the
 *  visible range and locally-hidden calendars. An all-day date reads as UTC midnight, so pad a day
 *  either side when asking by local days. */
export const listAllCalendarEvents = (range: { from?: string; to?: string; uid?: string } = {}) =>
  invoke<CalendarEvent[]>("list_all_calendar_events", {
    from: range.from ?? null,
    to: range.to ?? null,
    uid: range.uid ?? null,
  });

/** Fetch every selected calendar's events in `[from, to)` (ISO instants, at most four years) and keep
 *  them: how the calendar view loads the months after the live band as it scrolls to them. Waits
 *  behind a running sync; the views re-read on `calendar://synced`. Rejects when no calendar could
 *  be reached. */
export const loadCalendarMonths = (from: string, to: string) =>
  invoke<number>("load_calendar_months", { from, to });

/** Kept events whose title or location holds every word of `query` (case aside, in any script), for
 *  the search palette: one per repeating event (its next occurrence, or its last once over) and one
 *  per occurrence on several calendars, upcoming soonest first, then past latest first; at most
 *  `limit` (default 20, at most 50). Every kept event is searched, however old; descriptions and
 *  guests aren't. `hidden` (the Calendar tab's hidden calendars) are left out before the limit. */
export const searchCalendarEvents = (query: string, hidden: string[] = [], limit?: number) =>
  invoke<CalendarEvent[]>("search_calendar_events", { query, hidden, limit: limit ?? null });

/** The travel check's flight evidence about now: the legs touching `[now - 3 days, now + 2 days)` from
 *  the user's own main calendars (Gmail's flights, Gmail events whose two zones keep different clocks,
 *  and hand-typed two-zone "flight" events), and the hint (one of the user's own "flight" events
 *  started in the last 48 hours). One read of the mirror, nothing written; main window or the pop-out
 *  Calendar. Which zone the user should be in is decided on the page (`whereYouShouldBe`). */
export const flightEvidence = () => invoke<FlightEvidence>("flight_evidence");

/** The active PM flags anchored on a calendar event's iCal UID — for the event detail popup. */
export const eventFlags = (uid: string) => invoke<Flag[]>("event_flags", { uid });

// Which project an event belongs to (#1333). Kept in PM: neither call reads or writes the calendar's
// provider, so an event on a read-only or iCloud calendar has it too.

/** The event's project, or the one PM guesses. `eventId` is PM's own id for the row. */
export const eventProject = (eventId: string) => invoke<EventProject>("event_project", { eventId });

/** Say which project the event belongs to (null: none, which also stops the guessing). Resolves to how
 *  it reads now. */
export const setEventProject = (
  eventId: string,
  project: string | null,
  reach: EventProjectReach,
) => invoke<EventProject>("set_event_project", { eventId, project, reach });

/** A project page's meetings: those linked to it, and those PM thinks may belong there. */
export const projectMeetings = (project: string) =>
  invoke<ProjectMeetings>("project_meetings", { project });

/** Fire when an event's project may read differently: one was chosen in any window, a change to a
 *  repeating event carried its project to a new part, or a project was renamed, merged or deleted. */
export const onEventProjectsChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("calendar://projects-changed", () => handler());

// Who is coming to an event, and when PM reminds of it. Kept in PM: nobody is invited, and nothing is
// read from or written to the calendar's provider. Main window or the pop-out Calendar.

/** Who is on the event, and its reminder. `eventId` is PM's own id for the row. */
export const eventKept = (eventId: string) => invoke<EventKept>("event_kept", { eventId });

/** Put someone on an event, or take them off (`coming` false). Resolves to how it reads now. */
export const putPersonOnEvent = (
  eventId: string,
  person: number,
  coming: boolean,
  reach: EventProjectReach,
) => invoke<EventKept>("put_person_on_event", { eventId, person, coming, reach });

/** Remind of an event so many days before it (0: on the day), or not (null). */
export const remindOfEvent = (eventId: string, days: number | null, reach: EventProjectReach) =>
  invoke<EventKept>("remind_of_event", { eventId, days, reach });

/** Keep what a new event was made with: `made` is the permanent ID its create answered with. */
export const keepForNewEvent = (made: string, people: number[], days: number | null) =>
  invoke<void>("keep_for_new_event", { made, people, days });

/** The reminders due today, soonest first. */
export const dueEventReminders = () => invoke<DueEventReminder[]>("due_event_reminders");

/** What adds up today: reminders made of several facts, the most pressing first. */
export const whatAddsUp = () => invoke<AddsUp[]>("what_adds_up");

/** Put one of them away for today, or as it is (until it rests on something else), or bring it back. */
export const putAwayWhatAddsUp = (key: string, going: "today" | "as_it_is" | "back") =>
  invoke<void>("put_away_what_adds_up", { key, going });

/** "Got it": quiet until the event's next time, if it has one. */
export const dismissEventReminder = (eventId: string) =>
  invoke<void>("dismiss_event_reminder", { eventId });

/** Fire when who is on an event, or its reminder, may read differently, in any window. */
export const onEventKeptChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("calendar://kept-changed", () => handler());

// Repeat rules (#884, C11): pure reads for the editor's Repeat row. They change nothing.

/** The repeat menu's ready-made rules for an event starting on `day` (YYYY-MM-DD); none when the day
 *  can't be read. */
export const recurrencePresets = (day: string) =>
  invoke<RepeatPreset[]>("recurrence_presets", { day });

/** A rule in the repeat menu's words for an event starting at `start`, and the day its first
 *  occurrence falls on, or why it can't be saved. */
export const describeRecurrence = (rule: RepeatRule, start: RepeatStart) =>
  invoke<RepeatView>("describe_recurrence", { rule, start });

// Calendar editing (#884). Importable only from src/components/calendar/edit/useEventWrites.ts
// (eslint.config.js + scripts/check-calendar-write-fence.mjs); every command is main-window only.

/** Open a mirrored event (by its row id) for editing: Google's fresh copy, what may change, and the
 *  session the save names. `deviceZone` is the webview's IANA zone, or null when it can't tell
 *  (never a guessed UTC). */
export const getCalendarEventForEdit = (eventId: string, deviceZone: string | null) =>
  invoke<EditLoad>("get_calendar_event_for_edit", { eventId, deviceZone });

/** Save the fields the user changed in an open editor. Outcomes come back as data, never thrown.
 *  For an occurrence of a repeating event, `scope` says which occurrences and `choice` names the
 *  plan the user chose (a row's `token` from `seriesChoices`). `notify` is the user's Send / Don't
 *  send and `asked` the numbers the question showed: a save that would email someone without an
 *  answer for those numbers is answered `needs_choice` with nothing sent. */
export const updateCalendarEvent = (
  session: string,
  draft: EventPatchDraft,
  scope: SeriesScope | null = null,
  choice: string | null = null,
  notify: Notify | null = null,
  asked: GuestNotice | null = null,
) =>
  invoke<WriteOutcome>("update_calendar_event", { session, draft, scope, choice, notify, asked });

/** Move or resize an event to where it was dropped (C16a). The backend reads Google's copy first and
 *  moves it only if its time is still what the user dragged (`request.seen`); only its start and end
 *  are sent, and the event keeps its own zone. `scope` and `choice` as for a save (the choices are
 *  asked with this same request); `notify` and `asked` likewise. A one-off or one occurrence that
 *  lands comes back with an Undo offer. Outcomes come back as data, never thrown. */
export const rescheduleCalendarEvent = (
  request: MoveRequest,
  scope: SeriesScope | null = null,
  choice: string | null = null,
  notify: Notify | null = null,
  asked: GuestNotice | null = null,
) => invoke<WriteOutcome>("reschedule_calendar_event", { request, scope, choice, notify, asked });

/** Put back what a move or an editor's save just changed, by the token its Undo offer named: only
 *  while Google still holds what that write left, emailing whom it did. Outcomes come back as data. */
export const undoCalendarChange = (undoToken: string) =>
  invoke<WriteOutcome>("undo_calendar_change", { undoToken });

/** Reply to an invitation (by its row id): Yes, No or Maybe. `comment` null keeps the note Google
 *  holds, "" removes it. For an occurrence of a repeating event `scope` says this one or all of
 *  them. Google tells the organiser, with no question asked. Outcomes come back as data, never
 *  thrown. */
export const respondToCalendarEvent = (
  eventId: string,
  response: Rsvp,
  comment: string | null = null,
  scope: RsvpScope | null = null,
) => invoke<WriteOutcome>("respond_to_calendar_event", { eventId, response, comment, scope });

/** Create an event on one of PM's Google calendars (`calendarId`, PM's own id). Outcomes come back as
 *  data. `retryToken` (from an `ambiguous` outcome) looks for the earlier attempt and sends it again,
 *  under the same id, only if Google still doesn't show it, so a retry is very unlikely to make a
 *  second copy. `notify` and `asked` as for a save: a new event with guests and no answer is
 *  answered `needs_choice` with nothing sent. A retry sends the answer first sent. */
export const createCalendarEvent = (
  calendarId: string,
  draft: NewEventDraft,
  retryToken: string | null = null,
  notify: Notify | null = null,
  asked: GuestNotice | null = null,
) =>
  invoke<CreatedEvent>("create_calendar_event", { calendarId, draft, retryToken, notify, asked });

/** Ask for a calendar file (.ics) in PM's own file window, and read it. The backend holds what it read
 *  and the answer's `token` names it; the page never hands an event back. Null when none was picked. */
export const pickCalendarFile = () => invoke<CalendarFile | null>("pick_calendar_file");

/** How many of the held file's events are in this calendar already, as far as PM's copy of it says. */
export const calendarFileThere = (token: string, calendarId: string) =>
  invoke<number>("calendar_file_there", { token, calendarId });

/** Bring the held file's events into a calendar, one request for each. Called again it goes on where it
 *  stopped; nothing is made twice, and nobody is invited. */
export const bringInCalendarFile = (token: string, calendarId: string) =>
  invoke<FileBroughtIn>("bring_in_calendar_file", { token, calendarId });

/** Stop after the event it is at, or, with `close`, let the file go. */
export const stopCalendarFile = (token: string, close: boolean) =>
  invoke<void>("stop_calendar_file", { token, close });

/** The calendar changes that wait for a connection, the oldest first (#1723). Nothing is asked of the
 *  service. */
export const listWaitingCalendarChanges = () =>
  invoke<WaitingChange[]>("list_waiting_calendar_changes");

/** What the person says to one of them. `rev`: the version they saw. */
export const answerWaitingCalendarChange = (id: string, rev: number, answer: WaitingAnswer) =>
  invoke<void>("answer_waiting_calendar_change", { id, rev, answer });

/** Make a calendar on a Google account (`gcal:<email>`). Resolves to PM's id of it. */
export const createGoogleCalendar = (account: string, name: string, colour: string | null) =>
  invoke<string>("create_google_calendar", { account, name, colour });

/** Another name for a Google calendar of the account's own, or another colour for any calendar (`#rrggbb`,
 *  or Outlook's name for one of its nine); null leaves it. */
export const changeCalendarItself = (
  calendarId: string,
  name: string | null,
  colour: string | null,
) => invoke<void>("change_calendar", { calendarId, name, colour });

/** Who sees a Google calendar of the account's own, as Google has it now. */
export const googleCalendarSharing = (calendarId: string) =>
  invoke<CalendarShared[]>("google_calendar_sharing", { calendarId });

/** Share a Google calendar with one address, or change what it may do there. `seen`: the role shown for
 *  that address before, null for none. Google emails them. Resolves to who sees it afterwards. */
export const shareGoogleCalendar = (
  calendarId: string,
  who: string,
  access: CalendarAccess,
  seen: string | null,
) => invoke<CalendarShared[]>("share_google_calendar", { calendarId, who, access, seen });

/** Take one line away; `seen` is the role it was shown with. Resolves to who sees it afterwards. */
export const stopSharingGoogleCalendar = (calendarId: string, rule: string, seen: string) =>
  invoke<CalendarShared[]>("stop_sharing_google_calendar", { calendarId, rule, seen });

/** How many of the file's events are behind, while it is being brought in. */
export const onCalendarFileProgress = (handler: (done: number) => void): Promise<UnlistenFn> =>
  listen<number>("calendar://file-import", (e) => handler(e.payload));

/** Delete a mirrored event after an Undo window held by the backend. It goes to Google when the
 *  window ends, only if Google still holds what the user saw (`seen`); `onCalendarDeleteSettled`
 *  reports how it ended. `scope`, `choice`, `notify` and `asked` as for a save; the answer is kept
 *  with the hold. */
export const deleteCalendarEvent = (
  eventId: string,
  seen: SeenSummary,
  scope: SeriesScope | null = null,
  choice: string | null = null,
  notify: Notify | null = null,
  asked: GuestNotice | null = null,
) => invoke<DeleteStart>("delete_calendar_event", { eventId, seen, scope, choice, notify, asked });

/** Undo a held delete: true when it was still waiting (the event is kept). */
export const cancelCalendarDelete = (undoToken: string) =>
  invoke<boolean>("cancel_calendar_delete", { undoToken });

/** The deletes still in their Undo window, for a webview that reloaded and lost its own record. */
export const listHeldDeletes = () => invoke<HeldDeleteInfo[]>("list_held_deletes");

/** "This event", "This and following" and "All events" for a change to a repeating occurrence, each
 *  planned against Google's copies now: what it would do, or why it can't. Only reads go to Google. */
export const seriesChoices = (request: ChoiceRequest) =>
  invoke<SeriesChoices>("series_choices", { request });

/** How the repeating event a mirrored Google row belongs to repeats, in Google Calendar's words
 *  ("Weekly on Monday"), or null when PM can't say. Only a read goes to Google. */
export const getSeriesSummary = (eventId: string) =>
  invoke<string | null>("get_series_summary", { eventId });

/** Settle a "this and following" change PM couldn't finish (`token` from a `partial_split` outcome
 *  or a `pending` row): look again, remove the new part, or finish the change. */
export const settleSeriesSplit = (token: string, action: SplitAction) =>
  invoke<WriteOutcome>("settle_series_split", { token, action });

/** What PM's window shows of the sync of `modId`'s list with Google Calendar (#1405). `calendarId`: the one
 *  being looked at, for the person's own events that are in it already. */
export const modCalendarSyncView = (modId: string, calendarId: string | null) =>
  invoke<ModCalendarSyncView>("mod_calendar_sync_view", { modId, calendarId });

/** Turn it on and write the list, which must still be the one with the `digest` that was shown; `own` are
 *  the keys that go into the person's own events. False when the list changed since. */
export const turnOnModCalendarSync = (
  modId: string,
  calendarId: string,
  digest: string,
  own: string[],
) => invoke<boolean>("turn_on_mod_calendar_sync", { modId, calendarId, shown: digest, own });

/** Bring the lists that are on and Google Calendar together: `modId`'s or, with null, every one's. `yes`: the
 *  deletes that waited may go. True when something was sent. */
export const runModCalendarSync = (modId: string | null, yes: boolean) =>
  invoke<boolean>("run_mod_calendar_sync", { modId, yes });

/** Turn it off. `remove`: take PM's events out of the calendar too. False while some are still there. */
export const turnOffModCalendarSync = (modId: string, remove: boolean) =>
  invoke<boolean>("turn_off_mod_calendar_sync", { modId, remove });

/** Fires in the main window when a mod left another list, or answered a change made in Google. */
export const onModCalendarSyncDue = (handler: () => void): Promise<UnlistenFn> =>
  listen("mods://calendar-sync-due", () => handler());

/** A held delete went to Google, and this is what came of it (none for an undone one). */
export const onCalendarDeleteSettled = (
  handler: (settled: DeleteSettled) => void,
): Promise<UnlistenFn> =>
  listen<DeleteSettled>("calendar://delete-settled", (e) => handler(e.payload));

/** A save or delete changed the mirror of `calendar_id`: re-read the events. */
export const onCalendarWriteLanded = (
  handler: (landed: CalendarWriteLanded) => void,
): Promise<UnlistenFn> =>
  listen<CalendarWriteLanded>("calendar://write-outcome", (e) => handler(e.payload));

/** A sync or a change check wrote the events of these calendars: re-read them. */
export const onCalendarSynced = (handler: (synced: CalendarSynced) => void): Promise<UnlistenFn> =>
  listen<CalendarSynced>("calendar://synced", (e) => handler(e.payload));

// --- Google Drive (index-only connector, board card 4A) ---

/** The Drive connector's state: whether the shared Google client is set up + connected accounts. */
export const driveStatus = () => invoke<DriveStatus>("drive_status");

/** Connect a Google Drive account — opens the browser; resolves with the connected account. Pass an
 *  account's own project `clientId`/`clientSecret` to sign in with it (Advanced-Protection path), or
 *  `account` to reuse the project already saved for that account (see {@link googleSavedProjects});
 *  omit all three to use the shared group client. */
export const connectDrive = (
  clientId?: string,
  clientSecret?: string,
  account?: string,
  adding?: boolean,
  reconnect?: string,
) => invoke<DriveAccount>("connect_drive", { clientId, clientSecret, account, reconnect, adding });

/** Disconnect one account: forget its token + flag its items unreachable (kept findable). Names the
 *  features that still use the account, which kept PM's access at Google alive. */
export const disconnectDrive = (email: string) =>
  invoke<GoogleDisconnect>("disconnect_drive", { email });

/** What PM keeps of the files of an account (its id) on this computer. With a `draft`, what those settings would come
 *  to: nothing is saved. */
export const fileCopies = (account: string, draft?: CopySettings) =>
  invoke<FileCopies>("file_copies", { account, draft });

/** Save which files PM keeps copies of. What the new settings don't allow is deleted at once. */
export const setFileCopies = (account: string, settings: CopySettings) =>
  invoke<FileCopies>("set_file_copies", { account, settings });

/** Delete an account's copies. Its settings stay. */
export const deleteFileCopies = (account: string) =>
  invoke<FileCopies>("delete_file_copies", { account });

/** PM's copy of a document's file, when it has one. */
export const documentCopy = (docId: number) =>
  invoke<DocumentCopyHere | null>("document_copy", { docId });

/** Save that copy as the file `path`, which the person chose. */
export const saveDocumentCopy = (docId: number, path: string) =>
  invoke<void>("save_document_copy", { docId, path });

/** Start syncing one account (or all when `email` is null). Runs **detached** in the backend, so it
 *  keeps going if the user leaves Settings — progress arrives via the global `drive://sync` event
 *  (subscribe with {@link onDriveSync}). The returned promise resolves with the items-touched count
 *  when this call's sync finishes; it's fine to ignore it (the events + status drive the UI). */
export const syncDrive = (email: string | null) => invoke<number>("sync_drive", { account: email });

/** Re-index ONE Drive account from scratch: forget its delta cursor, then sync — so the pass
 *  re-enumerates everything in scope instead of asking the provider what changed.
 *
 *  The everyday "Sync now" rides a delta cursor and costs one request that usually returns an empty
 *  page. This costs a full listing, so it is a deliberate action behind a confirm, and the backend
 *  REFUSES it while a sync is running: that pass would end by writing a fresh cursor and quietly undo
 *  the clear. Nothing is deleted and unchanged files are not re-downloaded. */
export const reindexDrive = (email: string) => invoke<number>("reindex_drive", { account: email });

/** The current background-sync snapshot — used to restore the progress UI on returning to Settings,
 *  and to show the last finished sync's report. */
export const driveSyncStatus = () => invoke<DriveSyncState>("drive_sync_status");

/** Ask the running sync to stop after the current file. Already-indexed files are kept. */
export const stopDriveSync = () => invoke<void>("stop_drive_sync");

/** The in-flight rebuild's snapshot (or `running:false` when idle). Read on mount so a view that
 *  wasn't there when the rebuild started still shows its progress — the rebuild is detached from
 *  whoever started it, so the per-call channel below only reaches a listener that stayed mounted. */
export const rebuildStatus = () => invoke<IngestJobState>("rebuild_status");

/** Acknowledge the last finished rebuild's counts so the "Done — N ingested" line stops replaying
 *  on every mount. Leaves the per-file rows alone — the banner was the unwanted part, the list is
 *  the part that was asked for. No-ops while a rebuild is running. */
export const ackRebuildReport = () => invoke<void>("ack_rebuild_report");

/** Drop the whole finished-rebuild card, counts and rows. For the explicit dismiss, and for the
 *  start of an import — imports report through their own Channel and never write these rows, so a
 *  stale rebuild's Activity would otherwise be restored as if it were the import's. */
export const clearRebuildActivity = () => invoke<void>("clear_rebuild_activity");

/** Chat-identity integrity: how many chats there are, how many are correctly typed, plus the last
 *  automatic repair pass and a fresh one taken now. The check IS the repair — it runs the same
 *  idempotent pass — so looking can never leave damage behind. */
export const chatIdentityReport = () => invoke<ChatIdentityReport>("chat_identity_report");

/** Resume a rebuild interrupted by a previous app close/crash. Called once on launch; resolves true
 *  if one was started. It genuinely CONTINUES the interrupted pass: every document that pass had
 *  already committed is recognised and skipped, so only the work that was left is redone — including
 *  the connected files it would otherwise re-download. */
export const resumeRebuild = () => invoke<boolean>("resume_rebuild");

/** Subscribe to global rebuild progress (fires regardless of which view started it, and keeps
 *  firing after that view unmounts). */
export const onIngestProgress = (handler: (e: IngestEvent) => void): Promise<UnlistenFn> =>
  listen<IngestEvent>("ingest://progress", (e) => handler(e.payload));

/** Subscribe to global re-tag progress. Global for the same reason as `onIngestProgress`: the pass
 *  runs on an owned AppHandle and outlives the Teach tab that started it, so the audience must not
 *  be tied to that tab's lifetime. Pair with {@link retagStatus} on mount to rejoin a run already
 *  in flight. */
export const onRetagProgress = (handler: (e: RetagEvent) => void): Promise<UnlistenFn> =>
  listen<RetagEvent>("retag://progress", (e) => handler(e.payload));

/** Subscribe to live document arrivals — one per newly-committed, unreviewed document, emitted by
 *  every connector sync and by drag-and-drop import. Unlike `onIngestProgress` this reports rows
 *  coming into existence, not progress through a job, so a view can insert the row it carries.
 *
 *  Feeds the shared `documentFeed` store rather than handing callers a raw listener: arrivals need
 *  coalescing (a sync outpaces React) and must keep accumulating while no view is mounted. Subscribe
 *  via `onDocumentsLanded` there; this only has to be installed once. */
export const onDocumentLanded = (): Promise<UnlistenFn> =>
  listen<Document>("documents://landed", (e) => pushLanding(e.payload));

/** Resume a sync interrupted by a previous app close/crash mid-index. Called once on launch; resolves
 *  true if a resume was started. Already-indexed files survive, so it only does the outstanding work. */
export const resumeDriveSync = () => invoke<boolean>("resume_drive_sync");

/** Subscribe to global Drive sync progress (fires regardless of which view started the sync). */
export const onDriveSync = (handler: (e: SyncEvent) => void): Promise<UnlistenFn> =>
  listen<SyncEvent>("drive://sync", (e) => handler(e.payload));

/** The shared drives one account can see (for the "add shared drives" picker). */
export const listDriveSharedDrives = (email: string) =>
  invoke<SharedDrive[]>("list_drive_shared_drives", { email });

/** Shared drives already indexed by a DIFFERENT connected account → `{ [driveId]: ownerEmail }`. The
 *  scope picker greys those out (shared drives are de-duplicated — only the owner indexes a drive). */
export const driveSharedOwners = (email: string) =>
  invoke<Record<string, string>>("drive_shared_owners", { email });

/** Immediate subfolders of a folder in a shared drive (one lazy picker level). Pass the shared
 *  drive's id as `parentId` for the top level. */
export const listDriveFolders = (email: string, driveId: string, parentId: string) =>
  invoke<DriveFolder[]>("list_drive_folders", { email, driveId, parentId });

/** The account's "Shared with me" roots (top-level files/folders others shared directly), for the
 *  shared-with-me picker — both files and folders are selectable. */
export const listDriveSharedWithMeRoots = (email: string) =>
  invoke<SwmRoot[]>("list_drive_shared_with_me_roots", { email });

/** Shared-with-me roots already indexed by a DIFFERENT connected account → `{ [rootId]: ownerEmail }`.
 *  The picker greys those out (a shared-with-me root is de-duplicated — only its owner indexes it). */
export const driveSwmRootOwners = (email: string) =>
  invoke<Record<string, string>>("drive_swm_root_owners", { email });

/** Read one account's indexing scope (My Drive on/off + opted-in shared drives and folders). */
export const getDriveScope = (email: string) => invoke<DriveScope>("get_drive_scope", { email });

/** Persist one account's indexing scope; follow with `syncDrive(email)` to apply it. */
export const setDriveScope = (email: string, scope: DriveScope) =>
  invoke<void>("set_drive_scope", { email, scope });

// --- Microsoft OneDrive (index-only connector, board card 4B) ---

/** Save the user's BYO Microsoft client id (public client — no secret; keychain only). */
export const setMicrosoftClient = (clientId: string) =>
  invoke<void>("set_microsoft_client", { clientId });

/** Clear the Microsoft client id and sign out every OneDrive account (kept findable). */
export const clearMicrosoftClient = () => invoke<void>("clear_microsoft_client");

/** The OneDrive connector's state: whether the Microsoft client is set up + connected accounts. */
export const oneDriveStatus = () => invoke<OneDriveStatus>("onedrive_status");

/** Connect a Microsoft OneDrive account — opens the browser; resolves with the connected account. */
export const connectOneDrive = (adding?: boolean, reconnect?: string) =>
  invoke<OneDriveAccount>("connect_onedrive", { reconnect, adding });

/** Disconnect one account: forget its token + flag its items unreachable (kept findable). */
export const disconnectOneDrive = (email: string) => invoke<void>("disconnect_onedrive", { email });

/** Start syncing one account (or all when `email` is null). Detached in the backend — progress
 *  arrives via the global `onedrive://sync` event (subscribe with {@link onOneDriveSync}). */
export const syncOneDrive = (email: string | null) =>
  invoke<number>("sync_onedrive", { account: email });

/** Re-index ONE OneDrive account from scratch: forget its delta cursor, then sync — so the pass
 *  re-enumerates everything in scope instead of asking the provider what changed.
 *
 *  The everyday "Sync now" rides a delta cursor and costs one request that usually returns an empty
 *  page. This costs a full listing, so it is a deliberate action behind a confirm, and the backend
 *  REFUSES it while a sync is running: that pass would end by writing a fresh cursor and quietly undo
 *  the clear. Nothing is deleted and unchanged files are not re-downloaded. */
export const reindexOneDrive = (email: string) =>
  invoke<number>("reindex_onedrive", { account: email });

/** Remove every connector-indexed file and its filing, then sync every connector from scratch so
 *  each comes back new and unsorted (#1019). Refused during a sync, rebuild or import. Resolves to
 *  how many documents were removed; the re-fetch carries on in the background. Irreversible. */
export const resetConnectorDocuments = () => invoke<number>("reset_connector_documents");

/** The current background-sync snapshot — used to restore the progress UI on returning to Settings. */
export const oneDriveSyncStatus = () => invoke<OneDriveSyncState>("onedrive_sync_status");

/** Ask the running sync to stop after the current file. Already-indexed files are kept. */
export const stopOneDriveSync = () => invoke<void>("stop_onedrive_sync");

/** Resume a sync interrupted by a previous app close/crash mid-index. Called once on launch. */
export const resumeOneDriveSync = () => invoke<boolean>("resume_onedrive_sync");

/** Subscribe to global OneDrive sync progress (fires regardless of which view started the sync). */
export const onOneDriveSync = (handler: (e: SyncEvent) => void): Promise<UnlistenFn> =>
  listen<SyncEvent>("onedrive://sync", (e) => handler(e.payload));

/** Immediate subfolders of a folder (one lazy picker level); pass `null` for the drive root. */
export const listOneDriveFolders = (email: string, parentId: string | null) =>
  invoke<OneDriveFolder[]>("list_onedrive_folders", { email, parentId });

/** Read one account's indexing scope (whole drive, or the chosen folders). */
export const getOneDriveScope = (email: string) =>
  invoke<OneDriveScope>("get_onedrive_scope", { email });

/** Persist one account's indexing scope; follow with `syncOneDrive(email)` to apply it. */
export const setOneDriveScope = (email: string, scope: OneDriveScope) =>
  invoke<void>("set_onedrive_scope", { email, scope });

// --- Local folders (index-only connector, board card 6) ---

/** Every tracked local folder, with its live document count, state, and whether its path is present. */
export const listLocalFolders = () => invoke<LocalFolder[]>("list_local_folders");

/** Track a folder (by absolute path) — registers it and returns its stable key. Index it with
 *  {@link syncLocalFolder}; the live watcher then keeps it current. Re-adding a folder reuses its row. */
export const addLocalFolder = (path: string) => invoke<string>("add_local_folder", { path });

/** Stop tracking a folder: drop its registration and flag its items `unreachable` — they stay findable
 *  (summaries searchable offline), never hard-deleted, just like a cloud disconnect. Pass the key. */
export const removeLocalFolder = (key: string) => invoke<void>("remove_local_folder", { key });

/** The immediate child subfolders of `rel` (root-relative, `/`-joined; null/empty = the folder root)
 *  inside a tracked folder — one lazy level of the local folder picker. */
export const listLocalSubfolders = (key: string, rel: string | null) =>
  invoke<LocalSubfolder[]>("list_local_subfolders", { key, rel });

/** Persist a tracked folder's excluded subfolders (root-relative paths). Apply it with a
 *  {@link syncLocalFolder} — newly-excluded files soft-remove, un-excluded ones re-index. */
export const setLocalExcludes = (key: string, exclude: string[]) =>
  invoke<void>("set_local_excludes", { key, exclude });

/** Whether PM downloads a folder's files that are only in the cloud. Apply a yes with a
 *  {@link syncLocalFolder}. */
export const setLocalDownload = (key: string, download: boolean) =>
  invoke<void>("set_local_download", { key, download });

/** iCloud Drive's folder on this computer. Added with {@link addLocalFolder}, like any other. */
export const icloudDrive = () => invoke<ICloudDrive>("icloud_drive");

/** Start syncing one folder (or all when `folder` is null). Detached in the backend — progress arrives
 *  via the global `local://sync` event (subscribe with {@link onLocalSync}). */
export const syncLocalFolder = (folder: string | null) =>
  invoke<number>("sync_local_folder", { folder });

/** The current background local-sync snapshot — used to restore the progress UI on returning to Settings. */
export const localFolderSyncStatus = () => invoke<LocalFolderSyncState>("local_folder_sync_status");

/** Ask the running local sync to stop after the current file. Already-indexed files are kept. */
export const stopLocalFolderSync = () => invoke<void>("stop_local_folder_sync");

/** Resume a local sync interrupted by a previous app close/crash mid-index. Called once on launch. */
export const resumeLocalFolderSync = () => invoke<boolean>("resume_local_folder_sync");

/** Subscribe to global local-sync progress (fires regardless of which view started the sync). */
export const onLocalSync = (handler: (e: SyncEvent) => void): Promise<UnlistenFn> =>
  listen<SyncEvent>("local://sync", (e) => handler(e.payload));

/** Fire when the live filesystem watcher applied a batch of changes (a folder's items changed on disk
 *  outside a manual sync) — the UI refetches its folder list so counts/states stay current. */
export const onLocalChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("local://changed", () => handler());

/** Fetch an index-only document's full body live from its source (the body is never stored), plus
 *  whether the stored chunk offsets still index it exactly (so the reader can draw the overlay or
 *  offer a Re-index). */
export const fetchIndexOnlyBody = (docId: number) =>
  invoke<IndexOnlyFetch>("fetch_index_only_body", { docId });

/** Rebuild one index-only item's stored chunk map + summary against its current live body (the
 *  reader's "Re-index this item" — fixes a stale overlay, e.g. one left indexing the offline summary).
 *  Returns the exact body it embedded (+ aligned=true), so the reader redraws with no second fetch. */
export const reindexIndexOnly = (docId: number) =>
  invoke<IndexOnlyFetch>("reindex_index_only", { docId });

/** Promote an index-only Google Sheet to a full local spreadsheet import ("import fully"): pull the
 *  whole grid, index it locally, and flip the document off index-only. Returns the updated document. */
export const promoteIndexOnly = (docId: number) =>
  invoke<Document>("promote_index_only", { docId });

/** Whether the optional photo-OCR component (rapidocr + pi-heif) is installed. */
export const optionalOcrStatus = () => invoke<OcrStatus>("optional_ocr_status");

// ---- Settings → Voice: the speech engine on this computer. Each returns how things stand after it; what
// takes long goes on by itself, and `voiceStatus` says how far it is. ----

export const voiceStatus = () => invoke<VoiceStatus>("voice_status");

/** Download the speech engine and this model, or what of them is missing. */
export const installVoice = (model: string) => invoke<VoiceStatus>("install_voice", { model });

/** Delete this model from this computer, and the engine with the last one. */
export const removeVoice = (model: string) => invoke<VoiceStatus>("remove_voice", { model });

/** Download the model that tells a meeting's voices apart. */
export const installSpeakers = () => invoke<VoiceStatus>("install_speakers");
export const removeSpeakers = () => invoke<VoiceStatus>("remove_speakers");

/** Download the model that knows the user's voice from others. */
export const installOwnVoice = () => invoke<VoiceStatus>("install_own_voice");
/** Nobody is told apart after that. Asks first whether it's the user. */
export const removeOwnVoice = () => invoke<VoiceStatus>("remove_own_voice");
/** Begin with the first sentence. Asks whether it's the user. What PM has learned before stays until the last
 *  one is read. */
export const beginLearningVoice = () => invoke<void>("begin_learning_voice");
/** Forget the sentences that were read. */
export const endLearningVoice = () => invoke<void>("end_learning_voice");
/** Opens the microphone for one sentence. `onEvent` ends with `over`, after {@link stopDictation}. */
export const readSentence = (onEvent: (event: DictationEvent) => void) => {
  const channel = channelTo<DictationEvent>("read_sentence", onEvent);
  return invoke<number>("read_sentence", { onEvent: channel });
};
/** How that went. Null when PM has locked since: it begins with the first one again. */
export const sentenceRead = () => invoke<SentenceRead | null>("sentence_read");
/** Leave out what others say. Turning it off asks first whether it's the user. */
export const setOnlyMyVoice = (on: boolean) => invoke<VoiceStatus>("set_only_my_voice", { on });
/** Delete what PM has learned. Asks first whether it's the user. */
export const forgetMyVoice = () => invoke<VoiceStatus>("forget_my_voice");

/** Let the chosen model listen to its own recording and see whether this computer keeps up. */
export const tryVoice = () => invoke<VoiceStatus>("try_voice");

/** Stop the download or the try. */
export const stopVoice = () => invoke<VoiceStatus>("stop_voice");

export const setVoiceModel = (model: string) => invoke<VoiceStatus>("set_voice_model", { model });

export const setVoiceLanguage = (language: string) =>
  invoke<VoiceStatus>("set_voice_language", { language });

/** Who turns speech into words. Refused for a company there is no key for. */
export const setVoiceBy = (by: VoiceBy) => invoke<VoiceStatus>("set_voice_by", { by });

/** OpenRouter's speech models that keep nothing of what they are sent. */
export const voiceCloudModels = () => invoke<VoiceCloudModel[]>("voice_cloud_models");

export const setVoiceCloudModel = (model: string) =>
  invoke<VoiceStatus>("set_voice_cloud_model", { model });

/** Whether PM's Background model tidies up what was said into a text box. */
export const setVoiceTidy = (on: boolean) => invoke<VoiceStatus>("set_voice_tidy", { on });
/** The model that would do that now, or null when no Background model is chosen. */
export const voiceTidiedBy = () => invoke<VoiceTidiedBy | null>("voice_tidied_by");

/** Whether PM has ElevenLabs' key, and the daily limit for it. */
export const voiceKey = () => invoke<VoiceKeyState>("voice_key");
/** Keeps the key once ElevenLabs has said that it works. Refused with the reason otherwise. */
export const saveVoiceKey = (key: string) => invoke<void>("save_voice_key", { key });
/** Forgets it. Whoever had chosen ElevenLabs is back on this computer. */
export const clearVoiceKey = () => invoke<VoiceStatus>("clear_voice_key");

// ---- Speaking into PM's text boxes (Rust `commands/voice.rs`, `speech/dictation.rs`). The microphone and
// the sound stay in Rust; the page gets words. ----

/** Whether text boxes have a microphone: the Voice mod runs. */
export const voiceInputOn = () => invoke<boolean>("voice_input_on");
/** Whether the Focus box has an icon for a live talk: the Voice mod runs, and the assistant is on. */
export const talkOn = () => invoke<boolean>("talk_on");
/** Fires in every window when {@link voiceInputOn} or {@link talkOn} may answer differently. */
export const onVoiceInputChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("voice://changed", () => handler());
/** Opens the microphone. `onEvent` ends with `over`. */
export const startDictation = (onEvent: (event: DictationEvent) => void) => {
  const channel = channelTo<DictationEvent>("start_dictation", onEvent);
  return invoke<DictationBegun>("start_dictation", { onEvent: channel });
};
/** Asks once more for the words of what `over` said PM still has. The microphone stays closed. */
export const retryDictation = (id: number, onEvent: (event: DictationEvent) => void) => {
  const channel = channelTo<DictationEvent>("retry_dictation", onEvent);
  return invoke<DictationBegun>("retry_dictation", { id, onEvent: channel });
};
/** The same for a text box in the page of a mod: the words go from the backend to `session`'s frame
 *  (`voice.heard`), and none of them comes through here. `again` is the number of one to ask for once more.
 *  `onLeft` hears what is still to come after {@link leaveDictation}, and what sounded like somebody else when
 *  that page doesn't show the user `others`. */
export const startModDictation = (
  session: string,
  again: number | null,
  others: boolean,
  onLeft: (event: DictationEvent) => void,
) => {
  const channel = channelTo<DictationEvent>("start_mod_dictation", onLeft);
  return invoke<DictationBegun>("start_mod_dictation", {
    session,
    again,
    others,
    onLeft: channel,
  });
};
/** Closes the microphone. The last words still come. */
export const stopDictation = (id: number) => invoke<void>("stop_dictation", { id });
/** Closes the microphone, and nothing more comes. What PM still has of it goes too. */
export const dropDictation = (id: number) => invoke<void>("drop_dictation", { id });
/** The page shows who reads the words to tidy them up (`tidying`): PM asks them only after this. */
export const tidyDictation = (id: number) => invoke<void>("tidy_dictation", { id });
/** The frame it was for is gone. The last words come to `startModDictation`'s `onLeft`; false when there is
 *  nothing more to come, and then what PM still had of it goes too. */
export const leaveDictation = (id: number) => invoke<boolean>("leave_dictation", { id });

// ---- Talking with the assistant (Rust `commands/voice.rs`, `speech/aloud.rs`). One turn of the user is a
// dictation that ends by itself; `language` is the page's, in two letters. ----

/** `begins`: the first one of a talk, which ends a talk in another window. */
export const startTalkTurn = (
  language: string,
  begins: boolean,
  onEvent: (event: DictationEvent) => void,
) => {
  const channel = channelTo<DictationEvent>("start_talk_turn", onEvent);
  return invoke<DictationBegun>("start_talk_turn", { language, begins, onEvent: channel });
};
/** Gets ready to read aloud, in place of whatever PM was saying. `onEvent` ends with `over`. */
export const startSpeaking = (language: string, onEvent: (event: SpeakingEvent) => void) => {
  const channel = channelTo<SpeakingEvent>("start_speaking", onEvent);
  return invoke<SpeakingBegun>("start_speaking", { language, onEvent: channel });
};
/** One more sentence, in `tone` where the voice can. False when that is over. */
export const speakSentence = (id: number, text: string, tone: Tone | null = null) =>
  invoke<boolean>("speak", { id, text, tone });
/** No more come. It is over once they were heard. */
export const endSpeaking = (id: number) => invoke<void>("end_speaking", { id });
export const hushSpeaking = (id: number) => invoke<void>("hush", { id });
/** How PM talks with the user, in Settings → Voice. Refused for a company there is no key for. */
export const setVoiceAloud = (change: VoiceAloudChange) =>
  invoke<VoiceStatus>("set_voice_aloud", { change });
/** The voices of a company: OpenRouter's models that keep nothing, or those of the ElevenLabs account. */
export const voiceOnlineVoices = (by: VoiceBy) =>
  invoke<VoiceOnlineModel[]>("voice_online_voices", { by });
/** Voices that people share at ElevenLabs, a page at a time. `more`: there is another page. */
export const voiceLibrary = (wanted: VoiceWanted) =>
  invoke<{ voices: VoiceOnline[]; more: boolean }>("voice_library", { wanted });
/** Puts one of those among the voices of the user's account there. Resolves to its id in that account. */
export const addLibraryVoice = (owner: string, voice: string, name: string) =>
  invoke<string>("add_library_voice", { owner, voice, name });
/** Lets the user hear a voice before it is chosen. `sentences` is what it says, each with its tone; a
 *  recording says its own. Ends as {@link startSpeaking} does. */
export const hearVoice = (
  language: string,
  trying: VoiceTrying,
  sentences: [Tone | null, string][],
  onEvent: (event: SpeakingEvent) => void,
) => {
  const channel = channelTo<SpeakingEvent>("hear_voice", onEvent);
  return invoke<SpeakingBegun>("hear_voice", { language, trying, sentences, onEvent: channel });
};

// ---- Meetings (Rust `commands/meetings.rs`, `speech/recorder.rs`). The microphone and the sound stay in
// Rust. Each returns how the recording goes after it. ----

/** Whether there is a Meetings tab: the Meetings mod runs. `onVoiceInputChanged` says when to ask again. */
export const meetingsOn = () => invoke<boolean>("meetings_on");
export const meetingStatus = () => invoke<Meeting>("meeting_status");
/** The meetings that are documents now, the last one first. */
export const recordedMeetings = () => invoke<RecordedMeeting[]>("recorded_meetings");
/** Fires in every window, a few times a second while PM records. */
export const onMeeting = (handler: (meeting: Meeting) => void): Promise<UnlistenFn> =>
  listen<Meeting>("meeting://status", (e) => handler(e.payload));
/** Opens the microphone. An empty name becomes the date and time. With `speakers` the document says who
 *  spoke. With `computer` what this computer plays is recorded too, and your microphone turned down meanwhile
 *  unless you wear `headphones`. */
export const startMeeting = (as: {
  name: string;
  keepSound: boolean;
  summary: boolean;
  speakers: boolean;
  computer: boolean;
  headphones: boolean;
}) => invoke<Meeting>("start_meeting", as);
/** Closes the microphone. The document comes later. */
export const stopMeeting = () => invoke<Meeting>("stop_meeting");
/** Tries again to write it down. */
export const writeMeeting = () => invoke<Meeting>("write_meeting");
export const deleteMeeting = () => invoke<Meeting>("delete_meeting");
/** Saves the sound as `path`, and deletes PM's own copy. */
export const saveMeetingSound = (path: string) => invoke<Meeting>("save_meeting_sound", { path });
export const deleteMeetingSound = () => invoke<Meeting>("delete_meeting_sound");

/** The pill that floats above the other windows while PM records, as chosen on this computer. */
export const meetingPill = () => invoke<MeetingPill>("meeting_pill");
/** While PM records, the pill comes, goes or changes at once. */
export const setMeetingPill = (on: boolean, words: boolean) =>
  invoke<MeetingPill>("set_meeting_pill", { on, words });
/** Fires in every window when it was changed in one of them. */
export const onMeetingPill = (handler: (pill: MeetingPill) => void): Promise<UnlistenFn> =>
  listen<MeetingPill>("meeting://pill", (e) => handler(e.payload));
/** For "Remove PM data", as {@link destroyCalendarWindow}. */
export const destroyMeetingPill = () => invoke<void>("destroy_meeting_pill");

/** Install the optional photo-OCR component into the managed venv (a one-time download). Progress
 *  rides the `ocr://install` event (see `onOcrInstall`); removal is via `removeStorageComponent`. */
export const installOptionalOcr = () => invoke<void>("install_optional_ocr");

/** Download the model that says what a photo shows; its progress is `onDescriberInstall`'s. */
export const installPhotoDescriber = () => invoke<void>("install_photo_describer");

/** Inventory the large on-device components (venv, OCR stack, search model). */
export const listStorageComponents = () => invoke<StorageReport>("list_storage_components");

/** Remove an on-device component, enforced by the dependency cascade server-side. */
export const removeStorageComponent = (id: string) =>
  invoke<void>("remove_storage_component", { id });

/** Subscribe to an optional component's install-download progress on `<component>://install`. One
 *  channel shape for the optional downloads (OCR, and the macOS Python fetch); the thin
 *  `on*Install` aliases below name each channel for their callers. */
export const onInstallProgress = (
  component: "python" | "ocr" | "describer",
  handler: (e: InstallProgressEvent) => void,
): Promise<UnlistenFn> =>
  listen<InstallProgressEvent>(`${component}://install`, (e) => handler(e.payload));

/** Subscribe to the optional OCR download's progress (fires from whichever view triggered it). */
export const onOcrInstall = (handler: (e: InstallProgressEvent) => void): Promise<UnlistenFn> =>
  onInstallProgress("ocr", handler);

/** Subscribe to the download of the model that describes photos. */
export const onDescriberInstall = (
  handler: (e: InstallProgressEvent) => void,
): Promise<UnlistenFn> => onInstallProgress("describer", handler);

/** Subscribe to the macOS interpreter download's progress (fires during first-run setup when PM has
 *  to download Python because none was found on the machine). */
export const onPythonInstall = (handler: (e: InstallProgressEvent) => void): Promise<UnlistenFn> =>
  onInstallProgress("python", handler);

/** Open a document's source: an index-only web link (Drive/OneDrive) opens in the system browser; a
 *  local-folder file path is revealed-and-selected in the OS file manager. Supersedes `open_external_ref`. */
export const openSource = (docId: number) => invoke<void>("open_source", { docId });

/** The reader's body text: a local document's on-disk Markdown body (front-matter stripped, byte-exact to
 *  what the splitter chunked), or an index-only pointer's offline summary. */
export const readDocumentBody = (docId: number) => invoke<string>("read_document_body", { docId });

/** The document's chunk spans (leaves + parents, ordered) — the chunk-boundary overlay's data. */
export const documentChunkSpans = (docId: number) =>
  invoke<ChunkSpan[]>("document_chunk_spans", { docId });

/** Every place this document's file lives, anchor first then oldest-first (#710/#711). Empty for a
 *  vault document, a chat or a photo — none of which a connector found. */
export const documentLocations = (docId: number) =>
  invoke<DocumentLocation[]>("document_locations", { docId });

/** The decrypted original image for a photo saved into the vault, as base64 + mime; `null` when none was
 *  saved (the reader then falls back to the OCR body). */
export const readDocumentImage = (docId: number) =>
  invoke<ImageData | null>("read_document_image", { docId });

/** A picture of one of PM's own documents, by the name its text gives it (`lib/pictures.ts`); `null` when
 *  the vault has none of that name. */
export const readDocumentPicture = (name: string) =>
  invoke<ImageData | null>("read_document_picture", { name });

/** Keep a picture that was pasted into a document, given as its file in base64. */
export const addDocumentPicture = (base64: string) =>
  invoke<PictureAdded>("add_document_picture", { base64 });

/** Keep a picture from a file that was chosen or dropped on a document. */
export const addDocumentPictureFile = (path: string) =>
  invoke<PictureAdded>("add_document_picture_file", { path });

/** A document with its formatting, read from its file: on this computer, in Google Drive or in OneDrive.
 *  No view when it has no file, or one PM only takes the text of. */
export const viewDocument = (docId: number) => invoke<DocumentView>("view_document", { docId });

/** Pages of the PDF that `viewDocument` opened, drawn `width` pixels wide. */
export const viewDocumentPages = (docId: number, pages: number[], width: number) =>
  invoke<{ pages: PageDrawn[] }>("view_document_pages", { docId, pages, width });

/** Let go of the file `viewDocument` opened: the reader was closed. */
export const closeDocumentView = () => invoke<void>("close_document_view");

/** Open an arbitrary http(s) URL in the system browser. Used by the app-wide external-link handler
 *  (the webview can't open `target="_blank"` itself); the backend guards the scheme to http/https. */
export const openUrl = (url: string) => invoke<void>("open_url", { url });

/** Stop waiting for a browser sign-in (`SignInPage.id`): the page's link no longer works, and whatever
 *  started it ends as cancelled. */
export const cancelSignIn = (id: number) => invoke<void>("cancel_sign_in", { id });

/** A browser sign-in started (Google, Microsoft or Proton): PM opened, or couldn't open, the default
 *  browser on its page, and offers the link while it waits. */
export const onSignInOpened = (handler: (page: SignInPage) => void): Promise<UnlistenFn> =>
  listen<SignInPage>("signin://open", (e) => handler(e.payload));

/** A browser sign-in ended, however it ended: the id its `signin://open` carried. */
export const onSignInClosed = (handler: (id: number) => void): Promise<UnlistenFn> =>
  listen<number>("signin://closed", (e) => handler(e.payload));

/** Bump the backend user-activity clock (F-08). Called throttled from App's interaction listener so
 *  idle-gated background jobs back off during real use (reading/triaging/editing), not only on chat
 *  sends + ingest. Fire-and-forget: no payload, no return. */
export const markActivity = () => invoke<void>("mark_activity");

// --- Personal Assistant: Daily briefing (Step 7, spec §4 P1) ---

/** The stored "here's your picture today" briefing + whether it's due a refresh. */
export const getDailyBriefing = () => invoke<DailyBriefing>("get_daily_briefing");

/** Regenerate the briefing from the current focus-view state; returns the new one. The user asking
 *  — always spends a model call. */
export const refreshDailyBriefing = () => invoke<DailyBriefing>("refresh_daily_briefing");

/** Regenerate the briefing only if the facts it was written from have actually moved; returns the
 *  current one either way. The app checking — cheap enough to call on every launch, because a check
 *  that finds nothing changed is a DB pass and no model call. */
export const syncDailyBriefing = () => invoke<DailyBriefing>("sync_daily_briefing");

/** Subscribe to `briefing://updated` (the event name is `briefing.rs`'s `BRIEFING_UPDATED_EVENT`) —
 *  a regeneration landed, from any trigger in any window. Broadcast, so a briefing refreshed by the
 *  hourly scheduler, or by a Refresh clicked in the other window, still reaches this one. */
export const onBriefingUpdated = (handler: () => void): Promise<UnlistenFn> =>
  listen("briefing://updated", () => handler());

/** Each step of making the day's plan, from any trigger in any window, and null once it is over. */
export const onPlanning = (handler: (now: Planning | null) => void): Promise<UnlistenFn> =>
  listen<Planning | null>("briefing://planning", (e) => handler(e.payload));

/** Whether the tray / menu-bar icon is on. Backend-owned: Rust reads it at boot to decide the
 *  icon's visibility and whether closing the main window quits or hides (see tray.rs). */
export const getTrayEnabled = () => invoke<boolean>("get_tray_enabled");
export const setTrayEnabled = (enabled: boolean) => invoke<void>("set_tray_enabled", { enabled });

/** Put the always-on-top briefing window into an explicit state. Deliberately not a toggle: the
 *  Settings control means "on top ⇒ show, anything else ⇒ hide", and asking a toggle for the latter
 *  opened the window instead. */
export const setBriefingWindowVisible = (visible: boolean) =>
  invoke<void>("set_briefing_window_visible", { visible });

/** Destroy the briefing window outright, for "Remove PM data". Hiding is not enough: a hidden
 *  webview still runs, and this one persists theme preferences into the same origin store the main
 *  window is about to clear. It holds no capability entry, so it can neither be signalled nor check
 *  the main window's teardown flag — removing it is the only way to stop it writing. */
export const destroyBriefingWindow = () => invoke<void>("destroy_briefing_window");

/** Dismiss the always-on-top briefing window from its own ✕. Rust hides it and emits
 *  `briefing://closed` so the setting follows — see {@link onBriefingWindowClosed}. */
export const closeBriefingWindow = () => invoke<void>("close_briefing_window");

/** Bring PM's main window to the front — the briefing window's "Open PM" button, and the updater's
 *  failed-install path (the Windows plugin hides every window before the installer launch fails).
 *  A PM command, not `@tauri-apps/api/window`: that is `plugin:`-prefixed and ACL-gated, and the
 *  briefing webview's capability grants only dragging and event listen/unlisten. */
export const showMainWindow = () => invoke<void>("show_main_window");

/** Subscribe to `briefing://closed` (the event name is `tray.rs`'s `BRIEFING_CLOSED_EVENT`) — the
 *  always-on-top window was dismissed (its ✕, or the tray going off), so "Floating briefing" should
 *  stop claiming to be on top. */
export const onBriefingWindowClosed = (handler: () => void): Promise<UnlistenFn> =>
  listen("briefing://closed", () => handler());

// --- The pop-out Calendar (popout.rs, #1039) ---

/** Open the Calendar in a window of its own, or bring it forward. Rejects while PM is locked. */
export const openCalendarWindow = () => invoke<void>("open_calendar_window");

/** Destroy the pop-out Calendar, for "Remove PM data" (a second JS context on the same store). */
export const destroyCalendarWindow = () => invoke<void>("destroy_calendar_window");

/** The language this window starts in, and whether any but English can be chosen. */
export const appLanguageAtStart = () =>
  invoke<{ language: AppLanguage; testing: boolean }>("app_language");

/** Show PM in `language`. Every window loads its page again, so ask about unsaved text first. */
export const setAppLanguage = (language: AppLanguage) =>
  invoke<void>("set_app_language", { language });

/** Offer the languages that are being tested, or stop. Stopping puts PM back into English, and every window
 *  loads its page again if it was in another language. */
export const offerMoreLanguages = (on: boolean) => invoke<void>("set_language_testing", { on });

/** The language was changed, in this window or another. */
export const onAppLanguageChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("language://changed", handler);

/** Opening PM from anywhere (#1310): what was chosen, and how its key is doing. */
export const getOpenAnywhere = () => invoke<OpenAnywhereStatus>("get_open_anywhere");

/** Keep a choice and put it into force. Refused, with nothing changed, for a key PM can't have. */
export const setOpenAnywhere = (choice: OpenAnywhereChoice) =>
  invoke<OpenAnywhereStatus>("set_open_anywhere", { choice });

/** Open the desktop's own window for changing the key (Linux). */
export const changeOpenAnywhereKey = () => invoke<void>("change_open_anywhere_key");

/** Have KDE know the Copilot key, or no longer. It counts from the next login. */
export const setCopilotKey = (on: boolean) => invoke<OpenAnywhereStatus>("set_copilot_key", { on });

/** What the main window was asked to open and hasn't yet, as a word, once, or null. Ask only past every
 *  lock screen: what is taken is gone. */
export const takeOpenRequest = () => invoke<string | null>("take_open_request");

/** The pieces the small always-on-top window shows, as `lib/panelParts` reads them. */
export const getBriefingPanel = () => invoke<string>("get_briefing_panel");

/** The map PM can show (#1269): whether it streams, the areas the person downloaded, and what else is kept
 *  of it on this computer. */
export const getMapData = () => invoke<MapDataInfo>("get_map_data");

/** Turn streaming the map on or off. A refusal to turn it off means only that it couldn't be saved: it is
 *  off, so ask `getMapData` again. */
export const setMapStreaming = (on: boolean) => invoke<MapDataInfo>("set_map_streaming", { on });

/** Delete the parts of the map PM kept on this computer. The areas stay. */
export const clearMapData = () => invoke<MapDataInfo>("clear_map_data");

/** What downloading an area would come to, for each way to do it, the nearest first. Asks nobody. */
export const sizeMapArea = (bounds: MapAreaBounds) =>
  invoke<MapAreaSize[]>("size_map_area", { bounds });

/** Have the person choose, in the system's own window, the folder that downloaded areas go to from now on.
 *  Resolves how things stand after, or null when they chose none. */
export const chooseMapFolder = () => invoke<MapDataInfo | null>("choose_map_folder");

/** Let downloaded areas go to PM's own folder again, from now on. */
export const useOwnMapFolder = () => invoke<MapDataInfo>("use_own_map_folder");

/** Show the folder downloaded areas go to in the system's file manager. */
export const openMapFolder = () => invoke<void>("open_map_folder");

/** Download the first part of an area, into the folder `getMapData` names. Only ever from the person's own
 *  press on Download. Resolves once it has begun, or waits for the area that is being downloaded. */
export const downloadMapArea = (name: string, bounds: MapAreaBounds, maxZoom: MapAreaZoom) =>
  invoke<MapDataInfo>("download_map_area", { name, bounds, maxZoom });

/** Download the next part of an area that isn't whole: another press, which waits its turn too. */
export const downloadNextMapPart = (id: string) =>
  invoke<MapDataInfo>("download_next_map_part", { id });

/** Stop the download of an area, or take back one that waits. What came of it stays. */
export const stopMapDownload = (id: string) => invoke<MapDataInfo>("stop_map_download", { id });

/** Keep an area in PM's own folder after all, not in the one the person chose for it. `shown` as for
 *  {@link deleteMapArea}. Asks nobody. */
export const keepMapAreaHere = (id: string, shown: MapAreaPlace) =>
  invoke<MapDataInfo>("keep_map_area_here", { id, shown });

/** Delete an area and its file. `shown` is the `place` the person was told of: when it stands otherwise by
 *  then, nothing is deleted, and the refusal says how it does. */
export const deleteMapArea = (id: string, shown: MapAreaPlace) =>
  invoke<MapDataInfo>("delete_map_area", { id, shown });

/** Keep streaming to town level for a page that shows people, or let it go as near as streets. A refusal to
 *  turn it on means only that it couldn't be saved, so ask `getMapData` again. */
export const setMapTownLevel = (on: boolean) => invoke<MapDataInfo>("set_map_town_level", { on });

/** Download the lists of the world's postcodes and towns that aren't here, one after another. Only ever from the
 *  person's own press. Resolves at once; `getMapData` says how far they are. */
export const downloadPlaceLists = () => invoke<MapDataInfo>("download_place_lists");

/** Whether some photos know where they were taken, and PM lacks the list that would name the town. */
export const photosWantTowns = () => invoke<boolean>("photos_want_towns");

/** The person's own places, as Teach shows them, or null in a vault that somebody else shares: then the list is
 *  theirs. None of these calls answers with a position. */
export const getOwnPlaces = () => invoke<OwnPlace[] | null>("get_own_places");

/** What PM makes of an address, a postcode, a town or a position. Keeps nothing and asks no website. */
export const findOwnPlace = (text: string, spot: boolean) =>
  invoke<FoundPlace>("find_own_place", { text, spot });

/** Add a place, or with `id` change one. Without `at` one that is there stays where it is. */
export const saveOwnPlace = (
  id: number | null,
  name: string,
  kind: OwnPlaceKind,
  at: string | null,
  spot: boolean,
) => invoke<OwnPlace[]>("save_own_place", { id, name, kind, at, spot });

/** Make two into one, which keeps the name of `keep`. */
export const joinOwnPlaces = (keep: number, gone: number) =>
  invoke<OwnPlace[]>("join_own_places", { keep, gone });

export const deleteOwnPlace = (id: number) => invoke<OwnPlace[]>("delete_own_place", { id });

/** What PM knows of the places a mod offers: the town each is in, and which of them the person has already. Keeps
 *  nothing. */
export const lookAtOfferedPlaces = (places: readonly OfferedAt[]) =>
  invoke<OfferedViews>("look_at_offered_places", {
    places: places.map(({ at, exact }) => ({ at, exact })),
  });

/** Keep the ones the person ticked, as from the mod whose frame `session` is. False when that is gone. */
export const keepOfferedPlaces = (session: string, places: readonly TickedPlace[]) =>
  invoke<boolean>("keep_offered_places", { session, places });

/** Stop them, the one that comes and those that wait. The ones that are here stay. */
export const stopPlaceLists = () => invoke<MapDataInfo>("stop_place_lists");

/** Delete all of the lists. */
export const deletePlaceLists = () => invoke<MapDataInfo>("delete_place_lists");

/** Subscribe to `open-anywhere://pending`: something is waiting for {@link takeOpenRequest}. */
export const onOpenRequested = (handler: () => void): Promise<UnlistenFn> =>
  listen("open-anywhere://pending", () => handler());

/** Subscribe to `open-anywhere://status`: the key changed, or the desktop answered. */
export const onOpenAnywhereStatus = (handler: () => void): Promise<UnlistenFn> =>
  listen("open-anywhere://status", () => handler());

/** Subscribe to `briefing://panel`: the small window is to show other pieces ({@link getBriefingPanel}). */
export const onBriefingPanel = (handler: () => void): Promise<UnlistenFn> =>
  listen("briefing://panel", () => handler());

/** Where the main window should go, from a link in the pop-out Calendar or the briefing window. */
export interface MainNavigate {
  view: string;
  project?: string;
  /** With `view: "people"`, a person's people `uid`. */
  person?: string;
  /** With `view: "chat"`, a question to ask in a new chat. */
  question?: string;
  /** With `view: "open"`, the address of one thing of PM's (`lib/targets.ts`). */
  target?: string;
}

/** Show `to` in the main window and bring it forward: the pop-out's links to a project, the
 *  Pinboard's tab (`view: "mod:atlas.pinboard"`) or a person (`view: "people"` with their `uid`),
 *  and the briefing window's question (`view: "chat"`) or what a line of it is about
 *  (`view: "open"`), which are refused while PM is locked.
 *  The main window checks what it is sent (`navigateTarget`). */
export const showInMainWindow = (to: MainNavigate) =>
  invoke<void>("show_in_main_window", {
    view: to.view,
    project: to.project ?? null,
    person: to.person ?? null,
    question: to.question ?? null,
    target: to.target ?? null,
  });

/** Subscribe to `main://navigate` (popout.rs's `NAVIGATE_EVENT`), sent to the main window only. */
export const onMainNavigate = (handler: (to: MainNavigate) => void): Promise<UnlistenFn> =>
  listen<MainNavigate>("main://navigate", (e) => handler(e.payload));

/** Tell PM's other windows that a stored preference blob (`storedPrefs`) was just written, so they
 *  re-read it instead of writing their stale copy back over it. `from` names the writing window's
 *  JS context, so it can ignore its own announcement. */
export const announceStoredPref = (key: string, from: string) =>
  emit("prefs://stored", { key, from }).catch(() => {
    /* a window that can't emit (the briefing panel) writes no stored prefs */
  });

/** Subscribe to {@link announceStoredPref}. Every window hears every announcement, its own too. */
export const onStoredPref = (handler: (key: string, from: string) => void): Promise<UnlistenFn> =>
  listen<{ key: string; from: string }>("prefs://stored", (e) =>
    handler(e.payload.key, e.payload.from),
  );

/** Classify one line typed in the focus box (board card 9) and route it — mark a visible flag done,
 *  capture a durable preference, ask a flag-grounded question, or edit a project. One background
 *  classification call over the visible flags; the frontend acts on the returned route. */
export const routeFocusInput = (text: string) => invoke<FocusRoute>("route_focus_input", { text });

/** What was asked in the Focus box and answered under it (#1446), and the question PM is on. */
export const focusTalk = () => invoke<FocusTalk>("focus_talk");

/** Have the assistant answer one line. `onPiece` gets the words as they come; the answer that is kept has
 *  PM's links in it. Null when it was stopped. `aloud`: it is read to them, so it is asked for that way. */
export function askInFocus(
  text: string,
  onPiece: (piece: AnswerPiece) => void,
  aloud = false,
): Promise<FocusExchange | null> {
  const channel = channelTo<AnswerPiece>("ask_in_focus", onPiece);
  return invoke<FocusExchange | null>("ask_in_focus", { text, aloud, onWords: channel });
}

/** Have one line about PM itself answered (#1478). `guide` is what PM says about itself (`lib/pmGuide`), `idea`
 *  whether the line asks for something new. Null when it was stopped. */
export const askAboutPm = (text: string, guide: PmGuide, idea: boolean) =>
  invoke<FocusExchange | null>("ask_about_pm", { text, guide, idea });

/** Stop the answer that is being written, whichever window asked for it. */
export const stopFocusAnswer = () => invoke<void>("stop_focus_answer");

/** Fold the last answer away: the next line starts afresh. */
export const putFocusAnswerAway = () => invoke<FocusTalk>("put_focus_answer_away");

/** Forget every question and answer. */
export const clearFocusTalk = () => invoke<FocusTalk>("clear_focus_talk");

/** A new chat that begins with this exchange. Answers with its id. */
export const continueFocusInChat = (exchange: number) =>
  invoke<number>("continue_focus_in_chat", { exchange });

/** Have a chat look one line up on the web. `words` are what the assistant wrote for it and the person read.
 *  Without a press (`pressed`) it needs their yes to searches PM decides on. */
export const lookUp = (text: string, words: string | null, pressed: boolean) =>
  invoke<FocusTalk>("look_up", { text, words, pressed });

/** Stop a lookup, or put a failed one away. */
export const stopLookup = (id: number) => invoke<FocusTalk>("stop_lookup", { id });

/** Try a failed one again. A search that was paid for is used again. */
export const retryLookup = (id: number) => invoke<FocusTalk>("retry_lookup", { id });

/** What the assistant would search for, for a line that needs the web and something PM knows. Nothing is
 *  sent to the web. Null when PM can answer it alone. */
export const wordsToLookUp = (text: string) => invoke<string | null>("words_to_look_up", { text });

/** Turn a line into changes, which wait for a yes unless the person lets small ones happen at once. */
export const changeFromFocus = (text: string, flag: number | null) =>
  invoke<FocusOrdered>("change_from_focus", { text, flag });

/** The one the person meant, where a line fitted several. */
export const pickFocusChange = (text: string, draft: AssistantDraft) =>
  invoke<FocusOrdered>("pick_focus_change", { text, draft });

/** What else the router found in a line: something PM is to remember, or a reminder that is done. Something new about
 *  the person is kept at once and comes back as saved, unless it was said `aloud` or goes against what PM keeps: then
 *  it waits for a yes, like the reminder. Works with the assistant off too. */
export const askAboutFocusLine = (
  text: string,
  draft: DraftPreference | null,
  flag: number | null,
  aloud: boolean,
) => invoke<FocusOrdered>("ask_about_focus_line", { text, draft, flag, aloud });

/** Fires when a lookup has ended by itself, with an answer or without one. */
export const onLookedUp = (handler: () => void): Promise<UnlistenFn> =>
  listen("assistant://looked-up", () => handler());

/** Fires when a question is asked, answered, stopped or cleared, in any window. */
export const onFocusTalk = (handler: () => void): Promise<UnlistenFn> =>
  listen("assistant://talk", () => handler());

// --- Data folder: reveal + export ---

/** Where PM's data actually is (#712) — the vault folder the button below opens, plus this
 *  profile's own folder when a moved or joined vault has made them two different places. */
export const dataLocations = () => invoke<DataLocations>("data_locations");

/** Reveal the RESOLVED vault folder (encrypted store + Markdown vault) in the OS file manager. */
export const openDataFolder = () => invoke<void>("open_data_folder");

/** Bundle the data folder into a single .zip at `destPath` (store snapshot + vault;
 *  the regenerable runtime/ is excluded). The store stays encrypted in the archive. Resolves when the file
 *  is there; how far it is goes out on {@link onBackupProgress}, and {@link stopBackup} stops it. */
export const exportAllData = (destPath: string) => invoke<void>("export_all_data", { destPath });

/** "Remove PM data": erase the selected classes of on-machine data (regenerable runtime, vault +
 *  database, OS keychain). Selecting the keychain also revokes Google grants and reports connected
 *  Microsoft accounts (which have no programmatic revoke). Returns a summary; when `quitRequired` is
 *  set the app can no longer run and must be closed. Gated in the UI behind the full confirmation
 *  ladder — never call this without it. */
export const wipePmData = (selection: WipeSelection) =>
  invoke<WipeReport>("wipe_pm_data", { selection });

/** Rejects with the reason when `wipePmData` would refuse right now. Asked before the page clears its
 *  own preferences, which can't be undone. */
export const checkWipe = (selection: WipeSelection) => invoke<void>("check_wipe", { selection });

/** Run an OS user-presence check (Windows Hello / Touch ID) as the penultimate gate of the wipe
 *  ladder. `true` on success, `false` on cancel/failure, and it rejects when the verifier can't run
 *  at all (the caller treats that like a cancel). No session side effect. */
export const confirmWipeIdentity = () => invoke<boolean>("confirm_wipe_identity");

/** Recover from a bricked boot (the store is present but its key was lost, so it fails to open with
 *  "wrong key or corrupt file"): put the whole vault aside in a folder of its own, and open a new, empty
 *  one. Deletes nothing, and if the vault can't be moved it is where it was and there is no new one. Only
 *  permitted while a boot open-error is actually carried; keychain secrets (API keys, etc.) are left
 *  intact. The next `vaultStatus` says in `fresh_start` where the old vault is. */
export const resetAfterOpenError = () => invoke<void>("reset_after_open_error");

/** The old vaults and copies that PM keeps until they are deleted here, the newest first, measured. */
export const listOldVaults = () => invoke<SizedVault[]>("list_old_vaults");

/** Show one of them in the file manager. */
export const showOldVault = (id: string) => invoke<void>("show_old_vault", { id });

/** Delete one of them for good, with the key that was kept for it. Refused, with nothing deleted, while it
 *  is in use or PM may still need it to put a vault right. Callers ask first. */
export const deleteOldVault = (id: string) => invoke<void>("delete_old_vault", { id });

/** After a full "remove PM completely" wipe, launch the Windows uninstaller (which also removes the
 *  leftover data + WebView2 folders) so nothing of PM remains, then the caller exits. Rejects on
 *  non-Windows or a dev build with no installed uninstaller — the data is already gone regardless. */
export const launchUninstaller = () => invoke<void>("launch_uninstaller");

/** Reveal PM's own `.app` bundle in Finder, selected, so the user can drag it to the Trash — the
 *  macOS end of a full wipe, where there's no uninstaller to launch. PM never deletes itself: a
 *  self-delete fails invisibly under app translocation or from a read-only location, so the last
 *  step stays the user's. Rejects off macOS. */
export const revealAppInFinder = () => invoke<void>("reveal_app_in_finder");

// --- Encrypted backup (Proton Drive / user cloud) — PR1 local `.pmbackup` archive + restore ---

/** Create an encrypted, portable `.pmbackup` at `destPath`, protected by `passphrase`. Runs detached;
 *  progress arrives via the global `backup://progress` event (subscribe with {@link onBackupProgress}).
 *  Unlike the .zip export, this embeds the DB key inside the encrypted layer, so it restores anywhere. */
export const createLocalBackup = (destPath: string, passphrase: string) =>
  invoke<void>("create_local_backup", { destPath, passphrase });

/** Restore a `.pmbackup` into a fresh folder (validated before anything is promoted). Resolves with a
 *  summary; the live vault is untouched until you {@link switchToVault} to the restored one. */
export const restoreLocalBackup = (srcPath: string, passphrase: string) =>
  invoke<RestoreSummary>("restore_local_backup", { srcPath, passphrase });

/** Point this profile at a restored vault folder and open it (uses the key seeded during restore). On a
 *  fresh machine the vault is adopted into the profile's home location; a restored passphrase
 *  ("shareable") vault is made private on this device when `makePrivate`, else kept passphrase-protected
 *  (ignored for a device-mode restore). Resolves with what the reconcile couldn't do cleanly (warnings)
 *  and where each restored mod ended up, read after the same-machine recovery has run. Developer mode
 *  and connected apps are reset on the restored store before it opens (spec §1.11). */
export const switchToVault = async (folder: string, makePrivate: boolean) => {
  await suspendModFrames("vault");
  return invoke<SwitchOutcome>("switch_to_vault", { folder, makePrivate });
};

/** Whether backups also carry the mods' own saved data ("Also save mod data in my backups"). On
 *  unless turned off. Mod secrets and connected apps never leave in any backup or export. */
export const getBackupModData = () => invoke<boolean>("get_backup_mod_data");

/** Turn "Also save mod data in my backups" on or off; applies to the next backup, every destination. */
export const saveBackupModData = (enabled: boolean) =>
  invoke<void>("save_backup_mod_data", { enabled });

/** Whether backups also hold PM's copies of cloud files. Off unless turned on. */
export const getBackupCopies = () => invoke<BackupCopies>("get_backup_copies");

/** Turn that on or off; applies to the next backup, every destination. */
export const saveBackupCopies = (enabled: boolean) =>
  invoke<void>("save_backup_copies", { enabled });

/** The current backup/restore snapshot — restores the progress UI on return + shows the last result. */
export const backupStatus = () => invoke<BackupState>("backup_status");

/** Acknowledge the last run's outcome so its banner stops replaying. The banner is served from the
 *  backend snapshot on every mount, so a frontend-only dismiss comes straight back on the next tab
 *  switch — this is the only thing that actually clears it. */
export const clearBackupReport = () => invoke<void>("clear_backup_report");

/** Ask the running backup/restore to stop. A backup's partial output is discarded; a restore leaves the
 *  live vault untouched. */
export const stopBackup = () => invoke<void>("stop_backup");

/** Subscribe to global backup/restore progress (fires regardless of which view started it). */
export const onBackupProgress = (handler: (e: BackupEvent) => void): Promise<UnlistenFn> =>
  listen<BackupEvent>("backup://progress", (e) => handler(e.payload));

/** Whether the official `proton-drive` CLI is installed (for backing up to Proton Drive). When it
 *  isn't, the Backup UI links `install_url` — PM does not download the CLI itself. Probes a manual
 *  override first, then PATH + well-known install/download dirs, so it can be re-called after the
 *  user installs the CLI (no restart). */
export const protonCliStatus = () => invoke<ProtonCliStatus>("proton_cli_status");

/** Remember (or clear, with "") a manual path to the `proton-drive` binary, for when it lives
 *  somewhere auto-detection doesn't look. Rejects a non-empty path that isn't an existing file. */
/** Locate the proton-drive binary. The backend opens the file picker itself (L-5: the stored path is
 *  later spawned as a subprocess, so it must never be a webview-supplied string). Cancelling is a
 *  no-op that leaves the current setting untouched. */
export const setProtonCliPath = () => invoke<void>("set_proton_cli_path");

/** Whether the CLI has an active Proton session (+ the account email if available). */
export const protonStatus = () => invoke<ProtonConnStatus>("proton_status");

/** Sign in to Proton Drive — opens the browser and resolves once the flow completes. */
export const protonConnect = () => invoke<void>("proton_connect");

/** Sign out of Proton Drive. */
export const protonDisconnect = () => invoke<void>("proton_disconnect");

/** List PM's encrypted archives already on Proton Drive (newest first). */
export const listProtonBackups = () => invoke<BackupEntry[]>("list_proton_backups");

/** Pack an encrypted archive and push it to Proton Drive. Detached; progress on
 *  `backup://progress` ({@link onBackupProgress}). */
export const backupToProton = (passphrase: string) =>
  invoke<void>("backup_to_proton", { passphrase });

/** Download an archive from Proton Drive (by name) and restore it into a fresh folder; resolves
 *  with a summary. The live vault is untouched until you {@link switchToVault} to it. */
export const restoreFromProton = (name: string, passphrase: string) =>
  invoke<RestoreSummary>("restore_from_proton", { name, passphrase });

/** Back up now to ONE connected destination using the stored passphrase, pruning to keep-last-N like a
 *  scheduled run. Only usable once a passphrase is remembered. */
export const backupNow = (destination: BackupPlace) => invoke<void>("backup_now", { destination });

/** This vault's archive-name prefix, so the UI can count THIS vault's archives (vs. any other vault
 *  sharing the account/folder) for the reconciliation banner. */
export const backupArchivePrefix = () => invoke<string>("backup_archive_prefix");

/** Trim this vault's backups at a destination to keep-last-N now (the banner's "delete oldest").
 *  Recoverable in the clouds (Proton/Drive trash), for good in a folder. Returns what was trimmed and what
 *  the destination refused — see {@link RetentionOutcome}. */
export const pruneOwnBackups = (destination: BackupPlace) =>
  invoke<RetentionOutcome>("prune_own_backups", { destination });

/** The current automatic-backup schedule (cadence + retention + keychain opt-in + last run). */
export const getBackupSchedule = () => invoke<BackupSchedule>("get_backup_schedule");

/** What the last automatic backup didn't reach, or null. A destination that has had a backup since, or
 *  is no longer ticked, isn't in it. */
export const backupMissed = () => invoke<BackupMissedNote | null>("backup_missed");

/** Put that note away until a later run misses something. */
export const dismissBackupMissed = () => invoke<void>("dismiss_backup_missed");

/** The scheduler wrote a new note, or cleared the old one: read {@link backupMissed} again. */
export const onBackupMissed = (handler: () => void): Promise<UnlistenFn> =>
  listen<null>("backup://missed", () => handler());

/** Set the automatic-backup cadence + keep-last-N retention. A non-`off` cadence requires a
 *  stored passphrase first ({@link setBackupPassphrase}) or the command rejects. */
export const setBackupSchedule = (frequency: string, retentionN: number) =>
  invoke<void>("set_backup_schedule", { frequency, retentionN });

/** Store the backup passphrase in the OS keychain for unattended (scheduled) backups (opt-in). */
export const setBackupPassphrase = (passphrase: string) =>
  invoke<void>("set_backup_passphrase", { passphrase });

/** Forget the stored backup passphrase and turn automatic backups off. */
export const forgetBackupPassphrase = () => invoke<void>("forget_backup_passphrase");

/** Enable/disable each backup destination for scheduled runs. Enabling Google Drive requires a
 *  granted account (or the command rejects), mirroring the passphrase guard on the schedule. */
export const setBackupDestinations = (protonEnabled: boolean, gdriveEnabled: boolean) =>
  invoke<void>("set_backup_destinations", { protonEnabled, gdriveEnabled });

/** The Google Drive backup status: which account is set up, whether it has the drive.file write
 *  grant, whether it's enabled, and the connected accounts (for the first-grant picker). */
export const backupGdriveStatus = () => invoke<GdriveBackupStatus>("backup_gdrive_status");

/** Grant Google Drive backup access — runs an OAuth re-consent for the drive.file WRITE scope
 *  (connector scopes are read-only). Opens the browser; resolves with the updated status. Pass
 *  `email` to require signing in as a specific already-connected account. */
export const backupGdriveConnect = (email?: string) =>
  invoke<GdriveBackupStatus>("backup_gdrive_connect", { email: email ?? null });

/** Stop backing up to Google Drive (disable + forget the account; the token is kept if the account
 *  is also a read connector). */
export const backupGdriveDisconnect = () => invoke<void>("backup_gdrive_disconnect");

/** List PM's encrypted archives already on Google Drive (newest first). */
export const listGdriveBackups = () => invoke<BackupEntry[]>("list_gdrive_backups");

/** Pack an encrypted archive and push it to Google Drive. Detached; progress on
 *  `backup://progress` ({@link onBackupProgress}). */
export const backupToGdrive = (passphrase: string) =>
  invoke<void>("backup_to_gdrive", { passphrase });

/** Download an archive from Google Drive (by name) and restore it into a fresh folder; resolves
 *  with a summary. The live vault is untouched until you {@link switchToVault} to it. */
export const restoreFromGdrive = (name: string, passphrase: string) =>
  invoke<RestoreSummary>("restore_from_gdrive", { name, passphrase });

/** The folder or USB drive backups go to on this computer, and whether it is there now. A drive that
 *  sleeps can take some seconds to answer. */
export const backupFolderStatus = () => invoke<BackupFolderStatus>("backup_folder_status");

/** Ask for the folder in the system's own window (opened by Rust: the page never names a path) and use it
 *  from now on. Null when none was chosen; rejects with why a folder can't be used. */
export const chooseBackupFolder = () => invoke<BackupFolderStatus | null>("choose_backup_folder");

/** Tick or untick the folder for scheduled runs. Not in {@link setBackupDestinations}: it is this
 *  computer's choice and not the vault's. */
export const setBackupFolderEnabled = (enabled: boolean) =>
  invoke<void>("set_backup_folder_enabled", { enabled });

/** Stop using the folder. The backups in it stay. Can take some seconds, as PM clears up there first. */
export const forgetBackupFolder = () => invoke<void>("forget_backup_folder");

/** List the encrypted archives in the folder (newest first), and how many of them are surely this vault's. */
export const listFolderBackups = () => invoke<FolderBackups>("list_folder_backups");

/** Pack an encrypted archive and save it in the folder. Detached; progress on
 *  `backup://progress` ({@link onBackupProgress}). */
export const backupToFolder = (passphrase: string) =>
  invoke<void>("backup_to_folder", { passphrase });

/** Restore an archive from the folder (by name), read where it is; resolves with a summary. The live vault
 *  is untouched until you {@link switchToVault} to it. */
export const restoreFromFolder = (name: string, passphrase: string) =>
  invoke<RestoreSummary>("restore_from_folder", { name, passphrase });

// --- Local AI: Workbench (#296) + the user-configured local endpoint (#297) -------------------
// Thin wrappers over commands that already exist in the backend (src-tauri/src/local_ai.rs). The
// endpoint config/token stay in Rust — `has_token` on the config is presence-only.

/** Scan this machine's hardware (RAM/VRAM/CPU/GPU). Cached on the runtime; `force` re-scans. */
export const localHardwareScan = (force = false) =>
  invoke<LocalHardware>("local_hardware_scan", { force });

/** What the local server currently has loaded, and what PM may release (#786 item 8). */
export const localGpuResidency = () => invoke<LocalGpuResidency>("local_gpu_residency");

/** Hand the graphics card back now. Returns how many models were actually freed, so the UI can say
 *  "nothing to free" rather than implying it did something. Only ever releases models PM loaded. */
export const releaseLocalGpu = () => invoke<number>("release_local_gpu");

export const getLocalReleasePolicy = () => invoke<LocalReleaseSettings>("get_local_release_policy");

/** Store the release policy. Each argument left out (or `null`) leaves its stored value alone, so
 *  the battery row can write its one field without restating the policy. `idleMinutes` and
 *  `batteryIdleMinutes` are clamped in Rust, so an out-of-range value is corrected rather than
 *  rejected; `batteryIdleMinutes: 0` turns the on-battery release off. */
export const setLocalReleasePolicy = (
  policy: string | null,
  idleMinutes?: number,
  batteryIdleMinutes?: number,
) => invoke<void>("set_local_release_policy", { policy, idleMinutes, batteryIdleMinutes });

/** Store the On battery policy (#432). Each field left out leaves its stored value alone.
 *  `threshold: 0` is "never switch" and 100 is "as soon as it is unplugged", after `wait` seconds.
 *  `consent` names the roles a yes is about — it is added to any
 *  earlier yes and never covers a role the question didn't name — and `"none"` withdraws every yes.
 *  The backend pings `local-llm://status`, so the status snapshot catches up without a refetch. */
export const setLocalPowerPolicy = (p: {
  threshold?: number;
  wait?: number;
  roles?: PowerScope;
  consent?: PowerScope | "none";
}) =>
  invoke<void>("set_local_power_policy", {
    threshold: p.threshold ?? null,
    wait: p.wait ?? null,
    roles: p.roles ?? null,
    consent: p.consent ?? null,
  });

/** The person's other devices, a code that waits for one, and how they connect (the Dev tab). */
export const linkedDevices = () => invoke<LinkedDevices>("linked_devices");
/** Make a code for a phone to scan. It comes with {@link linkedDevices}. */
export const linkedInvite = () => invoke<void>("linked_invite");
/** Take the code back. */
export const linkedCancel = () => invoke<void>("linked_cancel");
/** Both devices show the same six digits. */
export const linkedAgree = (link: string) => invoke<void>("linked_agree", { link });
/** End a link. What came over it stays. */
export const linkedRemove = (link: string) => invoke<void>("linked_remove", { link });
/** What is left out stays as it is. An empty name is the computer's own again. */
export const linkedSettings = (p: {
  name?: string;
  relay?: boolean;
  takesHealth?: boolean;
  lendsModel?: boolean;
}) =>
  invoke<void>("linked_settings", {
    name: p.name ?? null,
    relay: p.relay ?? null,
    takesHealth: p.takesHealth ?? null,
    lendsModel: p.lendsModel ?? null,
  });
/** How the network is and what the links did lately, as text to copy. It takes some seconds. */
export const linkedReport = () => invoke<string>("linked_report");
/** The person read that a device ended the link. */
export const linkedEndedRead = () => invoke<void>("linked_ended_read");
/** What two devices changed before they met, and which version stayed. */
export const linkedDifferences = () => invoke<LinkDifference[]>("linked_differences");
/** Something about a link changed: read it again. */
export const onLinkedChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("linked-changed", () => handler());

/** Power saving: what is chosen and what is on (Settings › Power). */
export const powerSaving = () => invoke<PowerSaving>("power_saving");

/** Choose when power saving starts by itself and what it saves on. What is left out stays. "How soon" is
 *  the On battery rule's too: a change here is one there. */
export const setPowerSaving = (p: {
  auto?: boolean;
  level?: number;
  wait?: number;
  what?: PowerSave[];
}) =>
  invoke<void>("set_power_saving", {
    auto: p.auto ?? null,
    level: p.level ?? null,
    wait: p.wait ?? null,
    what: p.what ?? null,
  });

/** Switch it on, until it is switched off, or off, until the plug was in once. */
export const savePowerNow = (on: boolean) => invoke<void>("save_power_now", { on });

/** Power saving began, ended or was set otherwise: read it again. */
export const onPowerSaving = (handler: () => void): Promise<UnlistenFn> =>
  listen("power://saving", () => handler());

/** "Keep using local until I quit PM" (#432). Memory only — deliberately not a `set_*` command, so
 *  the Settings "Saved ✓" tick never claims something was saved that a restart forgets. */
export const keepLocalOnBattery = (on: boolean) => invoke<void>("keep_local_on_battery", { on });

/** "Switch now" (true) or "Stay here" (false), until the plug is back. Memory only, as above. */
export const answerBatteryMove = (toCloud: boolean) =>
  invoke<void>("answer_battery_move", { toCloud });

/** The Workbench payload: the hardware scan + the curated catalog scored against this machine +
 *  any models the configured endpoint already serves + any found on disk, sorted best-fit first. */
export const localModelRecommendations = () =>
  invoke<LocalRecommendations>("local_model_recommendations");

/** Point the on-disk model crawl (#449) at an extra folder, or clear it with `null`. Drops the
 *  cached crawl, so the next {@link localModelRecommendations} reflects the change. */
export const setLocalModelScanDir = (dir: string | null) =>
  invoke<void>("set_local_model_scan_dir", { dir });

/** Whether a better-fitting local model is worth mentioning right now (#437), or `null`. Cheap
 *  enough for the shell to call as the user navigates — it reuses the cached hardware scan and
 *  on-disk crawl and is otherwise pure. */
export const localBetterFitNotice = () => invoke<LocalBetterFit | null>("local_better_fit_notice");

/** Acknowledge the better-fit notice: silences it until the rescan cadence says to look again. */
export const dismissLocalBetterFit = () => invoke<void>("dismiss_local_better_fit");

/** How often PM re-checks for a better-fitting model. `manual` turns the notice off. */
export const setLocalModelRescanCadence = (cadence: LocalRescanCadence) =>
  invoke<void>("set_local_model_rescan_cadence", { cadence });

/** Auto-detect the three known local servers (Ollama / LM Studio / llama-server) on their ports. */
export const probeLocalLlmPorts = () => invoke<DetectedEndpoint[]>("probe_local_llm_ports");

/** Pre-save check of a candidate endpoint: normalises, resolves the posture (loopback/private/
 *  public), probes reachability + LAN exposure. Does NOT persist anything. */
export const checkLocalLlmEndpoint = (url: string, token?: string) =>
  invoke<EndpointCheck>("check_local_llm_endpoint", { url, token: token ?? null });

/** The saved local-endpoint config (base URL, per-role model + routing, token presence). */
export const getLocalLlmConfig = () => invoke<LocalLlmConfig>("get_local_llm_config");

/** Normalise + save the endpoint base URL; returns the normalised URL. Rejects a public cleartext
 *  URL (a token + chats would travel in the clear). */
export const setLocalLlmEndpoint = (url: string) =>
  invoke<string>("set_local_llm_endpoint", { url });

/** Forget the endpoint entirely: base URL, both role models, and the token (routing left as-is,
 *  which falls through to cloud without a base URL). */
export const clearLocalLlmEndpoint = () => invoke<void>("clear_local_llm_endpoint");

/** Assign (or clear, with an empty string) the model for a role. */
export const setLocalLlmRoleModel = (role: ListRole, model: string) =>
  invoke<void>("set_local_llm_role_model", { role, model });

/** Store / clear the optional bearer token for a remote OpenAI-compatible endpoint (OS keychain). */
export const setLocalLlmToken = (token: string) => invoke<void>("set_local_llm_token", { token });
export const clearLocalLlmToken = () => invoke<void>("clear_local_llm_token");

/** Whether the Local AI tab is at its defaults: none of its settings stored and no endpoint token.
 *  Drives the tab's "Reset to defaults" footer (#445). */
export const localAiSettingsAreDefault = () => invoke<boolean>("local_ai_settings_are_default");

/** Put the Local AI tab back to its defaults (#445): forget the server and its token, and every
 *  role, On battery, Model memory, extra-folder, update-check and licence setting, and the speed
 *  measurements (one that is running stops). Touches no model on any server or on disk, and neither
 *  the cloud key nor any chat. */
export async function resetLocalAiSettings(): Promise<void> {
  await invoke<void>("reset_local_ai_settings");
  // Not a `set_*` name, so `invoke` doesn't announce it, and settingsSaved.ts leaves a reset to be
  // added deliberately: it is a settings write — a whole tab of them — and the footer's "Saved ✓"
  // should confirm it the way every other tab's reset is confirmed.
  announceSettingSaved();
}

/** The Local AI switch (D7) and what it leaves for AI & Models to draw: which roles have nothing to
 *  answer them while it is off, and whether a server or token is still saved. */
export const getLocalAiSwitch = () => invoke<LocalAiSwitch>("get_local_ai_switch");

/** Switch Local AI on or off. Off empties the chosen local models, stops a download, a test, a speed
 *  measurement and background work, hands back the graphics card and leaves every local-routed role
 *  with no provider until a model is picked; the server address and token are kept. Answers with the
 *  switch as it now stands. Use `lib/localAiSwitch.ts`'s `setLocalAiEnabled`, which also tells
 *  every surface that reads the switch. */
export const setLocalAiSwitch = (on: boolean) =>
  invoke<LocalAiSwitch>("set_local_ai_enabled", { on });

/** The models the configured endpoint currently serves (for the pickers). Rejects if none is
 *  configured or it can't be reached. */
export const listLocalLlmModels = () => invoke<LocalServedModel[]>("list_local_llm_models");

/** A live endpoint status snapshot (configured / reachable / cooldown). Self-debounced to at most
 *  one server probe per 30s, so a fast poll can't hammer the user's server. */
export const localLlmStatus = () => invoke<LocalLlmStatus>("local_llm_status");

/** Ask the model bound to a role to actually answer something, and report what happened. */
export const testLocalLlm = (role: string) => invoke<LocalTestResult>("test_local_llm", { role });

/** The in-flight or last-finished test, so a remounted view picks it back up. */
export const activeLocalTest = () => invoke<LocalTestSnapshot | null>("active_local_test");

/** Start timing a model on this computer (#1305): three chat-sized answers, each after a rest. Resolves
 *  as soon as it has begun, and rejects with the reason, in words for the page, when it can't. How it
 *  goes is {@link activeLocalMeasure}'s; a result is in {@link localModelRecommendations} once that says
 *  `done`. */
export const measureLocalSpeed = (model: string) => invoke<void>("measure_local_speed", { model });

/** The running or last-finished speed measurement, so a remounted view picks it back up. */
export const activeLocalMeasure = () => invoke<LocalMeasure | null>("active_local_measure");

/** Stop the running speed measurement; nothing of it is kept. Resolves to whether there was one to
 *  stop: not when its result is already on its way to the store. */
export const cancelLocalMeasure = () => invoke<boolean>("cancel_local_measure");

/** Fires when the local endpoint's health may have changed — a chat/background call succeeded or
 *  failed (opening/closing a cooldown), or the endpoint was (re)configured or cleared. Payload-less:
 *  the listener refetches {@link localLlmStatus} itself (which is server-side debounced). Backend
 *  emitter: `llm_gateway::ping_status`. */
export const onLocalLlmStatus = (handler: () => void): Promise<UnlistenFn> =>
  listen("local-llm://status", () => handler());

/** What PM can have the connected server download with, asked of the server itself; null when it can't or
 *  doesn't answer. */
export const localServerDownloads = () => invoke<PullInto | null>("local_server_downloads");

/** Ask the connected server to download `model` into itself, streaming progress, if it can
 *  ({@link localServerDownloads}). PM downloads nothing itself; this triggers the user's own server to fetch
 *  the weights. */
export function pullLocalModel(
  model: string,
  onProgress: (event: PullProgress) => void,
): Promise<void> {
  const channel = channelTo<PullProgress>("pull_local_model", onProgress);
  return invoke<void>("pull_local_model", { model, onEvent: channel });
}

/** The one in-flight (or last-terminal) pull — the backend-owned job's snapshot. A settings view
 *  re-reads this on mount so a download survives tab switches instead of re-arming the button. */
export const activeLocalPull = () => invoke<PullSnapshot | null>("active_local_pull");

/** Stop the running pull (the backend aborts the request, which stops Ollama's download too).
 *  Resolves to whether there was a pull to stop. */
export const cancelLocalPull = () => invoke<boolean>("cancel_local_pull");

/** Record that the user has read a restricted model licence's terms, and get back the full accepted
 *  set. Keyed on the LICENCE, not the model — reading the Gemma Terms once covers every Gemma. This
 *  is disclosure, not permission: PM cannot and does not enforce a model publisher's terms. */
export function acceptLocalModelTerms(licenceId: string): Promise<string[]> {
  return invoke<string[]>("accept_local_model_terms", { licenceId });
}

// --- Mods: the sealed frame (Mods spec §1.4) --------------------------------
// Main window only: the backend refuses these from any other window.

/** What a mod's frame needs: the one-time URL its iframe loads (a second load of it, or any other
 *  page, is refused), and the session its bridge calls under. */
export interface ModFrameOpened {
  entryUrl: string;
  session: string;
}

/** One event the backend sends a frame's session (spec §1.5 "Events"): already filtered by the mod's
 *  grants in Rust, so every one that arrives here is one the mod may hear. `seq` counts from 1 per
 *  session and is what the frame acknowledges; `missed` says how many were dropped just before this
 *  one (the frame was too slow, or the event too large). modBridge.ts's `readEvent` reads it. */
export interface ModEventMessage {
  seq: number;
  name: string;
  payload: unknown;
  missed?: number;
}

/** Mint a mod frame's entry URL and session. The URL is good for one load, within a minute. The
 *  session's events come back on `onEvent` until the session ends; the backend keeps the channel with
 *  the session and drops it with it. */
export const modFrameOpen = (modId: string, onEvent: (message: ModEventMessage) => void) => {
  const events = new TauriChannel<ModEventMessage>();
  events.onmessage = onEvent;
  return invoke<ModFrameOpened>("mod_frame_open", { modId, events });
};

/** The frame of `session` has taken events up to `seq`: the window of events the backend may have
 *  outstanding for it slides. The backend ignores a session it doesn't know and clamps a number past
 *  what it sent. */
export const modEventsAck = (session: string, seq: number) =>
  invoke<void>("mod_events_ack", { session, seq });

/** PM's theme changed as `session`'s frame sees it: `theme` is the snapshot `theme.get` answers with
 *  (modTheme.ts). The backend tells that frame (`theme.changed`) if its mod may hear it, and answers
 *  nothing either way. */
export const modThemeChanged = (session: string, theme: unknown) =>
  invoke<void>("mod_theme_changed", { session, theme });

/** "Show on map" was pressed on somebody's record, and `session`'s frame is there to hear it: `place` is
 *  the keys `people.places` gives that row (showPlace.ts). The backend tells that frame (`map.showPlace`)
 *  if its mod may know where people are, and answers nothing either way. */
export const modShowPlace = (session: string, place: PlaceKeys) =>
  invoke<void>("mod_show_place", { session, place });

/** The repeating events of a calendar PM keeps, for PM's own list to tick from (PickEventsWindow.tsx). */
export const modRepeatingEvents = (calendarId: string) =>
  invoke<RepeatingEvent[]>("mod_repeating_events", { calendarId });

/** Hand the events of that list by those ids to `session`'s frame, which asked for it (`calendar.picked`).
 *  False when the frame wasn't told: it is gone, or its mod is off by now. */
export const modHandEvents = (session: string, calendarId: string, ids: string[]) =>
  invoke<boolean>("mod_hand_events", { session, calendarId, ids });

/** The flights, trains and stays in the person's calendars, for PM's own list to tick from
 *  (PickBookingsWindow.tsx), the latest first. */
export const modBookings = () => invoke<ModBooking[]>("mod_bookings");

/** Hand the ones of that list by those ids to `session`'s frame, which asked for it (`bookings.picked`). False
 *  when the frame wasn't told, as `modHandEvents`. */
export const modHandBookings = (session: string, ids: string[]) =>
  invoke<boolean>("mod_hand_bookings", { session, ids });

/** The person's documents, for PM's own list to tick from (PickDocumentsWindow.tsx): the ones that have one of the
 *  wanted words first, and of each the newest first. */
export const modDocuments = (wanted: DocumentsWanted) =>
  invoke<ModDocument[]>("mod_documents", { wanted });

/** Hand the ones of that list by those keys to `session`'s frame, which asked for it (`documents.picked`). False
 *  when the frame wasn't told, as `modHandEvents`. */
export const modHandDocuments = (session: string, keys: string[]) =>
  invoke<boolean>("mod_hand_documents", { session, keys });

/** Hand the text of one of them to `session`'s frame, which asked for it (`document.text`). False as above. */
export const modHandDocumentText = (session: string, key: string) =>
  invoke<boolean>("mod_hand_document_text", { session, key });

/** Who is at an event, with what PM knows of them, for PM's own list to tick from (PickPeopleWindow.tsx). Null when
 *  the event has gone. */
export const modPeopleAt = (event: ModEvent) =>
  invoke<ModPeopleAt | null>("mod_people_at", { event });

/** People of the address book by what is typed, for the same list. */
export const modFindPeople = (words: string) => invoke<ModPerson[]>("mod_find_people", { words });

/** Hand `session`'s frame, which asked for it, what was ticked of each of them, and the guests of `event` in
 *  `others` by name (`people.picked`). False when the frame wasn't told, as `modHandEvents`. */
export const modHandPeople = (
  session: string,
  people: { key: string; facts: string[] }[],
  event: ModEvent | null,
  others: string[],
) => invoke<boolean>("mod_hand_people", { session, people, event, others });

/** Save the picture a mod drew where the person says (`ui.savePicture`). False when they closed the window. */
export const modSavePicture = (name: string, png: string) =>
  invoke<boolean>("mod_save_picture", { name, png });

/** The same for a file of the mod's own data (`ui.saveFile`), written as JSON. */
export const modSaveFile = (name: string, json: string) =>
  invoke<boolean>("mod_save_file", { name, json });

/** Look for bookings in the next few mails that may hold one, when the person asked for it. It leaves out the
 *  accounts of `without`, which didn't answer before. */
export const mailLookForBookings = (without: string[]) =>
  invoke<MailBookingsLook>("mail_look_for_bookings", { without });

/** As `modHandBookings`, with the ones of `mailed` out of the person's mail. */
export const mailHandBookings = (session: string, ids: string[], mailed: string[]) =>
  invoke<boolean>("mail_hand_bookings", { session, ids, mailed });

/** End a frame's session: on unmount, and when the frame navigates (its second `load`). Closing an
 *  ended session is fine. */
export const modFrameClose = (session: string) => invoke<void>("mod_frame_close", { session });

/** Why PM is about to take a frame down: the seven words a frame is told (`lifecycle.suspend`'s
 *  `{reason}`, `SuspendReason` in Rust). */
export type ModSuspendReason =
  "hidden" | "locked" | "paused" | "uninstalled" | "updated" | "vault" | "quit";

/** Tell the frames of `modId` (every frame with none) that PM is about to take them down, and wait
 *  until each whose mod says `"answersSuspend": true` has saved and answered, or PM's own deadline
 *  (1.5 s) has passed (at once, when none of them says so). The backend holds the
 *  deadline; the page's is a little longer, so a backend that never answers costs the person this
 *  and no more. */
export const modFramesSuspend = (reason: ModSuspendReason, modId?: string) =>
  invoke<void>("mod_frames_suspend", { reason, modId: modId ?? null });

/** The frame of `session` answered `{ flushed: true }` on its port: what it held is saved. Counts only
 *  for a session PM asked, so a frame cannot answer early. */
export const modFrameFlushed = (session: string) => invoke<void>("mod_frame_flushed", { session });

/** The page's longest wait for [`modFramesSuspend`]: past the backend's deadline, so it is the
 *  backend's own that normally ends the wait. */
export const SUSPEND_PAGE_DEADLINE_MS = 2500;

/** [`modFramesSuspend`] that never rejects and never waits past [`SUSPEND_PAGE_DEADLINE_MS`]: what
 *  every path that retires a frame awaits. A failure or a silence means the frame is taken down
 *  without waiting. */
export async function suspendModFrames(reason: ModSuspendReason, modId?: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SUSPEND_PAGE_DEADLINE_MS);
  });
  try {
    await Promise.race([modFramesSuspend(reason, modId).catch(() => {}), deadline]);
  } catch {
    // A synchronous throw from a broken bridge: nothing to wait for.
  } finally {
    clearTimeout(timer);
  }
}

/** Relay one bridge call: `args` is the JSON text the bridge measured, so the backend checks its size
 *  before parsing it. The backend resolves the session to its mod (the frame never names one) and
 *  always answers with a reply, `{kind: "value" | "page" | "error", …}`, which modBridge.ts reads;
 *  every refusal comes back that way, with its `MOD-####` code. The one exception is the document
 *  vectors, which come back as a raw `ArrayBuffer` (a raw IPC body, not JSON; modBridge.ts's
 *  `readVectors` reads it). */
export const modCall = (session: string, method: string, args: string) =>
  invoke<unknown>("mod_call", { session, method, args });

/** Answer the question PM asked the person for a mod's call (PR C). A `mod_call` reply carrying
 *  `MOD-2003` holds `{token, summary}`: PM's own dialog shows the summary, and this sends the person's
 *  answer with the token, which is good once and for a minute. The backend finds the action it stored
 *  with the token, checks the call again, and performs it (Accept) or answers `MOD-2004` (Decline); the
 *  page never performs anything itself and never names an action. The answer is a reply like
 *  `modCall`'s, and the page relays it as the frame's answer. The token is the page's: it is never
 *  handed to the frame. */
export const modConfirm = (token: string, accept: boolean) =>
  invoke<unknown>("mod_confirm", { token, accept });

// --- Mods: the Mods tab (Mods spec §1.13) -------------------------------------------------------
// Main window only, and every one refuses while the vault is locked or another PM window is the
// writer. A refusal rejects with `{code, message}` (`modsErrorOf` in modsTypes.ts reads it): show the
// message, branch on the code. The types are in modsTypes.ts; every sentence in them is the
// backend's.

/** Every installed mod: its standing and the sentence for it, its permissions (with the maker's
 *  reason, the class, the decision and what is allowed now), an update waiting and why. */
export const listMods = () => invoke<ModInfo[]>("list_mods");

/** A mod's icon (PNG or WebP, from its verified files) for a `blob:` URL (`iconBlob`). */
export const modIcon = (modId: string) => invoke<ModIcon>("mod_icon", { modId });

/** The signed catalogue (Available), from the cached index. */
export const listCatalogue = () => invoke<Catalogue>("list_catalogue");

/** Read and verify the signed `.pmmod` at `path` and return what the consent screen shows,
 *  installing nothing. An unsigned file rejects with the `unsigned` code. */
export const installModFile = (path: string) => invoke<ConsentScreen>("install_mod_file", { path });

/** Install what a consent screen's `token` staged, writing `decisions` (permission id to yes or no:
 *  an answer for every permission the screen marked `answerRequired`) as grants. Good once. For an
 *  unsigned file's screen (`screen.unsigned` set) `confirmId` must be the mod's id as the user typed
 *  it, or this rejects with `confirm-mismatch`; developer mode is read again (`dev-mode-off`). A
 *  signed screen ignores `confirmId`. */
export const installModConsented = (
  token: string,
  decisions: Record<string, boolean>,
  confirmId?: string,
) => invoke<InstallResult>("install_mod_consented", { token, decisions, confirmId });

/** Read and verify the UNSIGNED `.pmmod` at `path` (the one `installModFile` rejected with
 *  `unsigned`) and return the stark screen, installing nothing. Rejects `dev-mode-off` while developer
 *  mode is off for this device (PM reads that itself). Then `installModConsented` with the typed
 *  id. */
export const installUnsignedFile = (path: string) =>
  invoke<ConsentScreen>("install_unsigned_file", { path });

/** Whether developer mode is on for THIS device in this vault: PM's own record, the only authority
 *  (`capabilities.tsx` keeps a cache of it). Rejects `no-store` until the vault is open. */
export const devModeState = () => invoke<DevModeState>("dev_mode_state");

/** Switch developer mode for this device and wait for the write. Off pauses every unsigned mod, on
 *  resumes exactly those it paused. The answer is what it is now; a rejection means nothing changed. */
export const devModeSwitch = (on: boolean) => invoke<DevSwitch>("dev_mode_switch", { on });

// ---- The assistant (#1440, #1441) -------------------------------------------------------------------
// Main window only, and off while developer mode is. Each switch answers with what holds now.

/** Whether the assistant is on for this computer, and whether it may read contacts. */
export const assistantState = () => invoke<AssistantSwitches>("assistant_state");
export const setAssistantOn = (enabled: boolean) =>
  invoke<AssistantSwitches>("set_assistant_on", { enabled });
export const setAssistantContacts = (enabled: boolean) =>
  invoke<AssistantSwitches>("set_assistant_contacts", { enabled });

/** What a chat may see of PM (#1442); with null, what holds for a chat that isn't there yet. */
export const chatAccess = (conversationId: number | null) =>
  invoke<ChatAreaState[]>("chat_access", { conversationId });

/** This chat's own answer for `areas`; `allowed` null takes it back, so the rule for every chat holds. */
export const answerChatAccess = (
  conversationId: number,
  areas: ChatArea[],
  allowed: boolean | null,
) => invoke<ChatAreaState[]>("answer_chat_access", { conversationId, areas, allowed });

/** The rule for every chat. "never" also stops what a single chat was allowed. */
export const setChatAccessRule = (areas: ChatArea[], rule: ChatAccessRule) =>
  invoke<ChatAreaState[]>("set_chat_access_rule", { areas, rule });

/** What the assistant would read now, exactly, for a model served with `modelWindow` tokens (null: not
 *  known), marking what is newer than `since`. Nothing is sent. Rejects while the assistant is off. */
export const assistantBundle = (
  mode: AssistantMode,
  modelWindow: number | null,
  since: string | null,
) => invoke<AssistantPart[]>("assistant_bundle", { mode, modelWindow, since });

/** The day's plan, its settings, and what one is likely to cost. */
export const assistantPlan = () => invoke<DayPlanState>("assistant_plan");
/** Set the hour a day begins at, the monthly limit in dollars (null: none), and whether mail is in it. */
export const setAssistantPlan = (hour: number, limitUsd: number | null, mail: boolean) =>
  invoke<DayPlanState>("set_assistant_plan", { hour, limitUsd, mail });
/** Have the assistant plan the day now. Rejects with why it couldn't, and then the last plan stays. */
export const planTheDay = () => invoke<DayPlanState>("plan_the_day");
/** Put a point of the plan away (or, with Undo, back): it stays away for a month, in the next plans too. */
export const putPlanPointAway = (key: string, away: boolean) =>
  invoke<void>("put_plan_point_away", { key, away });
/** Developer mode: today's bundle to the assistant's model and to this one. Neither answer is kept. */
export const compareDayPlans = (entry: { provider: string; model: string }) =>
  invoke<ComparedPlan[]>("compare_day_plans", { entry });

// What the assistant changes (#1445). The Focus box's two windows may call these. Suggesting and saying yes need the
// assistant on, except for what the person typed into the Focus box and for what PM may remember about them; the log
// and undo don't.

/** Whether one small change the person asked for is made at once, or PM asks every time. */
export const setAssistantSmall = (atOnce: boolean) =>
  invoke<AssistantSwitches>("set_assistant_small", { atOnce });

/** Whether the assistant may see the person's health figures, and whose models may. */
export const assistantHealth = () => invoke<HealthYes>("assistant_health");
export const setAssistantHealth = (enabled: boolean) =>
  invoke<HealthYes>("set_assistant_health", { enabled });
export const setAssistantMoods = (enabled: boolean) =>
  invoke<HealthYes>("set_assistant_moods", { enabled });
export const setAssistantHealthCompany = (company: HealthCompany, enabled: boolean) =>
  invoke<HealthYes>("set_assistant_health_company", { company, enabled });

/** What waits for a yes, and what PM saved without asking and the person hasn't put away yet. */
export const assistantWaiting = () => invoke<AssistantEntry[]>("assistant_waiting");
/** The person put away what PM saved without asking. It stays saved. */
export const sawAssistantChange = (id: number) => invoke<void>("saw_assistant_change", { id });

/** What other apps on this computer asked the assistant and were told, the newest first. */
export const assistantAppTalk = () => invoke<AssistantAppTalk[]>("assistant_app_talk");

/** Forget all of it. */
export const clearAssistantAppTalk = () => invoke<void>("clear_assistant_app_talk");

/** What the assistant changed, the newest first: `most` after the first `skip`. */
export const assistantLog = (skip: number, most: number) =>
  invoke<AssistantLog>("assistant_log", { skip, most });

/** Yes or no to these, each on its own. `anyway` goes ahead with one that came back as `changed`. */
export const decideAssistantChanges = (ids: number[], yes: boolean, anyway = false) =>
  invoke<AssistantOutcome[]>("decide_assistant_changes", { ids, yes, anyway });

/** The person's own version of a change that waits. */
export const reviseAssistantChange = (id: number, change: AssistantChange) =>
  invoke<AssistantEntry>("revise_assistant_change", { id, change });

/** Undo these, the newest first whatever order they are in. */
export const undoAssistantChanges = (ids: number[], anyway = false) =>
  invoke<AssistantOutcome[]>("undo_assistant_changes", { ids, anyway });

/** "That isn't about me", of something PM saved by itself: it goes, and PM doesn't come with it again. */
export const notAboutMe = (id: number) => invoke<AssistantOutcome[]>("not_about_me", { id });

/** Undo the newest change that stands; again, the one before it. Empty when there is none. */
export const undoLastAssistantChange = () =>
  invoke<AssistantOutcome[]>("undo_last_assistant_change");

/** Write down in that list what the Calendar tab did for a line `said` in the Focus box. Changes no calendar.
 *  Answers the row, for `setEventUndone`. */
export const noteEventChange = (said: string, title: string, change: EventChange) =>
  invoke<number>("note_event_change", { said, title, change });

/** The Calendar tab took that change back, or put it on again. */
export const setEventUndone = (id: number, undone: boolean) =>
  invoke<void>("set_event_undone", { id, undone });

/** The Developer tab's trial: the documents that say what other AI apps are doing, as PM last read them. Each
 *  of these answers all of them. */
export const workLogState = () => invoke<WorkLog[]>("work_log_state");
/** Read the Google document at `link` from now on, beside the others. PM has to have it already. */
export const chooseWorkLog = (link: string) => invoke<WorkLog[]>("choose_work_log", { link });
export const readWorkLog = (file: string) => invoke<WorkLog[]>("read_work_log", { file });
/** Stop reading that one, and forget what was read of it. The document stays where it is. */
export const stopWorkLog = (file: string) => invoke<WorkLog[]>("stop_work_log", { file });

/** The documents and folders PM watches for additions (#1513). */
export const watchList = () => invoke<Watching>("watch_list");
/** Watch a document: PM reads it at its source and keeps its entries, encrypted. */
export const watchDocument = (document: number, sorting: WatchSorting) =>
  invoke<Watching>("watch_document", { document, sorting });
/** Watch the documents directly in a connected folder (`source_parent_folder_id`), now and later. */
export const watchFolder = (folder: string, sorting: WatchSorting) =>
  invoke<Watching>("watch_folder", { folder, sorting });
/** Stop, and delete the entries. The document or folder stays. */
export const stopWatching = (watch: number) => invoke<Watching>("stop_watching", { watch });
/** Read one of them again now. */
export const readWatched = (watch: number) => invoke<Watching>("read_watched", { watch });
/** What is in one of them, the entries found last first. */
export const watchedEntries = (watch: number) =>
  invoke<WatchedEntry[]>("watched_entries", { watch });
/** Whether one watch's new entries are filed in projects, and whether PM asks first. */
export const setWatchSorting = (watch: number, sorting: WatchSorting) =>
  invoke<void>("set_watch_sorting", { watch, sorting });
/** The new entries, and the names in the work log, that wait for a yes. */
export const entriesWaiting = () => invoke<EntriesWaiting>("entries_waiting");
/** File entries where the user says, or nowhere. All of them, or none when a project is gone. */
export const fileEntries = (decisions: EntryDecision[]) =>
  invoke<void>("file_entries", { decisions });
/** Which project a name in the work log is, or null for none of them. */
export const workNameIs = (name: string, project: string | null) =>
  invoke<void>("work_name_is", { name, project });
/** What was filed in a project, and what the work log says about it. */
export const entriesInProject = (project: string) =>
  invoke<EntriesInProject>("entries_in_project", { project });
/** Fires after what is watched, what was found in it, or where that is filed changed. */
export const onWatchChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("watch://changed", () => handler());

/** The tabs of a connected spreadsheet, read where it lives, with what PM takes their columns for (#1706). */
export const trackedLook = (document: number) =>
  invoke<TrackedPart[]>("tracked_look", { document });
/** Track a tab's rows as milestones from now on, or change how it is tracked. */
export const trackedSave = (
  document: number,
  part: string,
  project: string,
  mapping: TrackedMapping,
) => invoke<TrackedTaken>("tracked_save", { document, part, project, mapping });
/** The lists with milestones in a project. */
export const trackedIn = (project: string) => invoke<TrackedList[]>("tracked_in", { project });
/** Which of these documents look like a list to track, and aren't tracked. Nothing is fetched. */
export const trackedOffers = (documents: number[]) =>
  invoke<number[]>("tracked_offers", { documents });
/** Read one list again now. */
export const trackedRead = (list: number) => invoke<void>("tracked_read", { list });
/** Stop tracking a list; its milestones stay as the person's own, or go. */
export const trackedStop = (list: number, keep: boolean) =>
  invoke<void>("tracked_stop", { list, keep });
/** The answer about rows that aren't in the list any more: keep their milestones, or remove them. */
export const trackedSettle = (list: number, keep: boolean) =>
  invoke<void>("tracked_settle", { list, keep });
/** Fires after a list was read, chosen or let go of. */
export const onTrackedChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("tracked://changed", () => handler());

/** Developer mode: suggest `task` as if it was asked for, or with null a few changes to what is in PM. */
export const assistantTry = (task: string | null) =>
  invoke<AssistantProposed>("assistant_try", { task });

/** Fires after anything changed what waits or what the log says, in any window. */
export const onAssistantChanged = (handler: () => void): Promise<UnlistenFn> =>
  listen("assistant://changed", () => handler());

// ---- Connected apps (Mods spec 1.16) ----------------------------------------------------------------
// Settings > Data & Security. A refusal rejects with `{code, message}` like the Mods commands; show the
// message. None of these ever returns a token except `mcpConnectApp`, once.

/** Whether this build shows connected apps at all (a release build only on an OS Bobby has tested).
 *  Built into the app, so it needs no vault. */
export const mcpOffered = () => invoke<boolean>("mcp_offered");

/** What the section shows: this device's switch, the apps, whether the connection point is open and
 *  why not. Never a token. Rejects `no-store` until the vault is open. */
export const mcpState = () => invoke<McpState>("mcp_state");

/** Switch connected apps on or off for THIS device in this vault; answers with the state as it is now. */
export const mcpSetOn = (on: boolean) => invoke<McpState>("mcp_set_on", { on });

/** Make an app that may read `scopes` (permission ids) and answer with its token and the config text
 *  that carries it. The ONLY time the token is ever in the page: show it, let it be copied, drop it. */
export const mcpConnectApp = (name: string, scopes: string[]) =>
  invoke<McpConnected>("mcp_connect_app", { name, scopes });

/** Take an app away and end its connections; answers with the state as it is now. */
export const mcpRevoke = (clientId: number) => invoke<McpState>("mcp_revoke", { clientId });

/** The Developer kit's readouts, all from Rust so the page keeps no copy that could drift: the API
 *  version and its deprecation window, every row of the dispatch table, the build-time limits, the
 *  web engine's seal, and each mounted frame's event counters. Read-only. Rejects `dev-mode-off`
 *  while developer mode is off for this device. (The Test keys section is drawn from the shared mod
 *  rows and `modSecretSave`, not from this.) */
export const devKitInfo = () => invoke<DevKitInfo>("dev_kit_info");

/** Read the developer's unpacked folder at `path` (an absolute path) and return the stark screen,
 *  loading nothing: the same screen as `installUnsignedFile`'s, with `from: "folder"`, `tier: "third"`
 *  and `unsigned.testFolder` set. Rejects `dev-mode-off` while developer mode is off for this device
 *  (PM reads that itself, before it reads the folder). Then `installModConsented` with the typed id:
 *  it reads the folder again and loads it only if its manifest is still the one the screen showed
 *  (otherwise `consent-expired`). A loaded folder is read in place (never copied, never written to)
 *  and lasts until PM restarts, the store closes, or developer mode goes off. */
export const loadTestMod = (path: string) => invoke<ConsentScreen>("load_test_mod", { path });

/** Read a loaded test folder again and replace what it serves: the Reload button. The mod's grants,
 *  install id and storage are kept, but only for a manifest that is the same mod from the same maker
 *  asking for nothing more than the user approved; otherwise it rejects, the old files keep running
 *  and the reason is on `listTestMods`'s entry (load the folder again to see the new screen). */
export const reloadTestMod = (id: string) => invoke<Reloaded>("reload_test_mod", { id });

/** End a loaded folder's session now: its row and what it stored go. Its files are never touched. */
export const unloadTestMod = (id: string) => invoke<void>("unload_test_mod", { id });

/** The folders loaded now, with why the last reload failed (if it did) and whether a save reloads. */
export const listTestMods = () => invoke<TestModStatus[]>("list_test_mods");

/** The page is alive: sent every 2 s while a mod frame is mounted, and at once when the page's
 *  visibility changes (`modWatchdog.ts`). `visible` is whether the page is on screen. About 10 s
 *  of silence with a frame mounted and the window shown makes PM pause the mod last active and
 *  reload the page. */
export const modsHeartbeat = (visible: boolean) => invoke<void>("mods_heartbeat", { visible });

/** Subscribe to `mods://dev-mode`: developer mode was switched for this device, from any window. */
export const onDevMode = (handler: (e: { on: boolean }) => void): Promise<UnlistenFn> =>
  listen<{ on: boolean }>("mods://dev-mode", (e) => handler(e.payload));

/** Download a catalogue mod and return its consent screen, installing nothing. */
export const installFromCatalogue = (modId: string) =>
  invoke<ConsentScreen>("install_from_catalogue", { modId });

/** An update waiting for approval: download it and return the consent screen with what is new
 *  marked, then `installModConsented`. */
export const approveUpdate = (modId: string) => invoke<ConsentScreen>("approve_update", { modId });

/** Put back exactly the installed version of a parked signed catalogue mod. */
export const repairMod = (modId: string) => invoke<Repaired>("repair_mod", { modId });

/** What uninstalling would take and what would stay (the tasks, milestones and documents it made). */
export const uninstallPreview = (modId: string) =>
  invoke<UninstallPreview>("uninstall_preview", { modId });

/** Uninstall, deleting what the mod made only with `alsoDeleteGifts`. `alsoDeleteMap` lets go of what PM
 *  kept of the map and stops streaming it, when this is the last mod that draws one. Show the preview
 *  first: the mod's private storage goes with it. The answer says what to prune from `localStorage`
 *  (`prune`). */
export const uninstallMod = (modId: string, alsoDeleteGifts: boolean, alsoDeleteMap: boolean) =>
  invoke<ModUninstalled>("uninstall_mod", { modId, alsoDeleteGifts, alsoDeleteMap });

/** The Pinboard's notes as the uninstall dialog would keep them (null for any other mod). */
export const uninstallNotesPlan = (modId: string) =>
  invoke<NotesPlan | null>("uninstall_notes_plan", { modId });

/** Save one of the Pinboard's notes as a document and read it back; the dialog calls it note by note
 *  and uninstalls only when every call answered. Rejects with a typed refusal. */
export const uninstallSaveNote = (modId: string, key: string) =>
  invoke<NoteSaved>("uninstall_save_note", { modId, key });

/** Write the Pinboard's notes as `.md` files (`notes`) and its whole board as one `.json` file
 *  (`board`) into a folder PM asks the person for. Null when they cancel. */
export const uninstallExportFiles = (modId: string, notes: boolean, board: boolean) =>
  invoke<ExportOutcome | null>("uninstall_export_files", { modId, notes, board });

/** Pause a running mod: its data stays. */
export const pauseMod = (modId: string) => invoke<void>("pause_mod", { modId });

/** Turn the user's own pause off. Rejects with the safety list's words while it names the mod, and
 *  never lifts the safety list's or developer mode's pause. */
export const resumeMod = (modId: string) => invoke<ModStandingAfter>("resume_mod", { modId });

/** The first-open "Turn on" of an auto-installed mod (D17): the user's answers become grants, the mod
 *  starts, and this counts as accepting the Mods disclaimer. */
export const consentMod = (modId: string, decisions: Record<string, boolean>) =>
  invoke<ModStandingAfter>("consent_mod", { modId, decisions });

/** One permission toggled on a mod's row (or a first-use prompt's answer). Rejects with
 *  `grant-refused` where unsigned mods may not hold both reads and the internet.
 *
 *  `capUsd` is the monthly AI limit the money prompt's field held: only with a yes to `ai`, and
 *  written in the same transaction as the grant (a refused grant leaves no limit, a refused limit
 *  no grant). Anything else sends none. `ownKey` is what that prompt said about the person's own
 *  key, when the request would go to it: the answer is kept for this computer. */
export const modPermissionDecide = (
  modId: string,
  permission: string,
  granted: boolean,
  capUsd?: number,
  ownKey?: AiOwnKeyChoice,
) => invoke<void>("mod_permission_decide", { modId, permission, granted, capUsd, ownKey });

/** The Mods row's buttons beside an answer about the person's own key: `forget` takes it away, so
 *  the mod's next request asks again; otherwise it becomes a no. This computer's answer only. */
export const modOwnKeyClear = (modId: string, provider: DirectProviderId, forget: boolean) =>
  invoke<void>("mod_own_key_clear", { modId, provider, forget });

/** What the money prompt says about the route a mod's AI call would take now (the person's own
 *  settings). Reads only; rejects for a mod that is not installed or never asked for the AI. */
export const modAiPromptInfo = (modId: string) =>
  invoke<AiPromptInfo>("mod_ai_prompt_info", { modId });

/** Set a mod's monthly AI limit from its row, or take it away with null (the next paid call then
 *  asks for one). Raising it is felt at once; lowering it below what is used refuses further paid
 *  calls. Rejects with fixed words for a number PM cannot use. */
export const modAiCapSet = (modId: string, capUsd: number | null) =>
  invoke<void>("mod_ai_cap_set", { modId, capUsd });

/** Save the key the user typed for one of a mod's declared slots, in PM's encrypted store, bound to
 *  the slot's host and header. An empty value deletes it. Answers the mod's slots (a bool each,
 *  never the key) and rejects with fixed words that never quote what was typed. The component that
 *  calls this clears its field the moment it settles. */
export const modSecretSave = (modId: string, name: string, value: string) =>
  invoke<ModSecretSlot[]>("mod_secret_save", { modId, name, value });

/** Delete the key of one slot. */
export const modSecretClear = (modId: string, name: string) =>
  invoke<void>("mod_secret_clear", { modId, name });

/** The mod's slots and whether each has a key now. */
export const modSecretStatus = (modId: string) =>
  invoke<ModSecretSlot[]>("mod_secret_status", { modId });

/** Whether this device has accepted the Mods disclaimer in this vault (per device AND per vault). */
export const modsDisclaimerState = () => invoke<ModsDisclaimerState>("mods_disclaimer_state");

/** "I understand". */
export const acceptModsDisclaimer = () => invoke<void>("accept_mods_disclaimer");

/** When the safety list was last checked ("not checked since …" after 30 days), whether this
 *  machine's record of it is damaged, and the strips to draw. */
export const modsSafetyStatus = () => invoke<ModsSafetyStatus>("mods_safety_status");

/** Dismiss the "X is back on" strip. */
export const dismissModResumed = (modId: string) => invoke<void>("dismiss_mod_resumed", { modId });

/** Start the safety list over from a damaged record: it forgets the highest list seen and the keys
 *  seen revoked until a list names them again, so ask first. Rejects `not-allowed` unless the record
 *  really is unusable. Then fetches. */
export const resetSafetyRecord = () => invoke<ModsResetResult>("reset_safety_record");

/** "Try now" under an Installing tab: fetch the safety list now and let PM install the mod it still
 *  owes this vault (the Map, once a migration says so). Offline it says so; it never rejects for
 *  that. */
export const retryAutoInstall = () => invoke<ModsRetryResult>("retry_auto_install");

/** Which auto-installed mods landed in this vault, and whether the Map's device-local view prefs
 *  still wait to be handed over (both empty for a vault with no auto-install). */
export const modsHandoverState = () => invoke<ModsHandoverState>("mods_handover_state");

/** Hand this device's Map view prefs to the Map mod's storage (it fills only what the mod lacks).
 *  Resolves true when it did or there was nothing left to hand over. The device's own keys stay:
 *  every vault on the device is owed them once. */
export const adoptMapPrefs = (layoutMode: string, cohesion: number, labels: boolean) =>
  invoke<boolean>("adopt_map_prefs", { layoutMode, cohesion, labels });

/** Hand this device's three Pinboard nags (null: this device never set it) to the Pinboard mod's
 *  storage; it fills only what the mod lacks. Resolves true when it did or there was nothing left.
 *  The device's own keys stay. Dormant until PM's move of the Pinboard has run. */
export const adoptPinboardPrefs = (
  confirmDelete: boolean | null,
  showPast: boolean | null,
  showCompleted: boolean | null,
) => invoke<boolean>("adopt_pinboard_prefs", { confirmDelete, showPast, showCompleted });

/** What PM's strips about the Pinboard's move say: both boards kept, a copy with characters
 *  replaced, a board a restore put back, a board that cannot move yet. Booleans and a word, never
 *  the board's text. */
export const pinboardMoveState = () => invoke<PinboardMoveState>("pinboard_move_state");

/** "Use my old board": the mod's board is saved as "board before move" first, then the old one
 *  becomes the mod's. Nothing is deleted. Rejects (nothing changed) with the reason in words. */
export const pinboardUseOldBoard = () => invoke<void>("pinboard_use_old_board");

/** Clear one of the move's notes: `conflict` ("Keep this one"), `repaired` or `restored` ("OK"). */
export const pinboardMoveDismiss = (note: "conflict" | "repaired" | "restored") =>
  invoke<void>("pinboard_move_dismiss", { note });

/** Subscribe to `mods://changed`: the installed mods, or what the registry serves, changed (an
 *  install, a pause, the safety list's pass, the startup load, a restore's recovery). Read the rows
 *  again; a listener that missed one reads them on mount anyway. */
export const onModsChanged = (handler: (e: ModsChanged) => void): Promise<UnlistenFn> =>
  listen<ModsChanged>("mods://changed", (e) => handler(e.payload));

/** Subscribe to `mods://notice`: the safety list paused, resumed or removed a mod, an update waits,
 *  or the record is damaged. It may fire before the page listens, so draw the strips from
 *  `modsSafetyStatus` too. */
export const onModsNotice = (handler: (n: ModNotice) => void): Promise<UnlistenFn> =>
  listen<ModNotice>("mods://notice", (e) => handler(e.payload));

// PM's own record (Settings › Data & Security › What PM records, `own_record.rs`).

sendNotesWith((notes: PageNote[]) => invoke<void>("record_from_page", { notes }));

/** The main window has its page: how long PM took to start. */
export const recordWindowReady = () => invoke<void>("record_window_ready");

export const ownRecordState = () => invoke<OwnRecord>("own_record_state");

export const setOwnRecord = (on: boolean) => invoke<void>("set_own_record", { on });

/** The person's yes or no to recording what they do in PM. */
export const setOwnRecordActions = (on: boolean) => invoke<void>("set_own_record_actions", { on });

/** A report on the last 1, 7, 30 or 90 days, as text to read. `full` puts in what errors said, and `actions`
 *  what the person did, `asked` what they asked the assistant. */
export const ownRecordReport = (days: number, full: boolean, actions: boolean, asked: boolean) =>
  invoke<string>("own_record_report", { days, full, actions, asked });

/** Save the report made last where the person says. `false` when they changed their mind. */
export const saveOwnRecordReport = () => invoke<boolean>("save_own_record_report");

export const deleteOwnRecord = () => invoke<void>("delete_own_record");

/** The assistant's log, for the Developer tab: what was typed in the Focus box, and all that came of it. */
export const askedLog = () => invoke<AskedLog>("asked_log");

export const setAskedLog = (on: boolean) => invoke<void>("set_asked_log", { on });

/** Forget the line `id`, or with null all of them. */
export const forgetAsked = (id: number | null) => invoke<void>("forget_asked", { id });

/** A press in the Focus box, for the assistant's log. Whatever comes of it, the press goes on. */
export const noteAsked = (line: string, what: AskedStep, said = "") =>
  void invoke<void>("note_asked", { line, what, said }).catch(() => {});
