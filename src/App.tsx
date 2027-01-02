// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { globalChats } from "./lib/chatNav";
import { useCalendarChangeCheck } from "./lib/useCalendarChangeCheck";
import { isTypingTarget } from "./lib/calendarNavKey";
import { isAnyDialogOpen, onceNoDialogIsOpen } from "./lib/useDialogLayer";
import { CalendarView } from "./components/calendar/CalendarView";
import { watchHeldDeletes } from "./components/calendar/edit/useEventWrites";
import { ChatView } from "./components/ChatView";
import { DirectRouteChip } from "./components/DirectRouteChip";
import { footerRow } from "./lib/directProviders";
import { firstEditLine, upgradeChatModel } from "./lib/roleRoute";
import { ProviderChip } from "./components/ProviderChip";
import { ThinkingToggle } from "./components/ThinkingToggle";
import { BackupMissedStrip } from "./components/BackupMissedStrip";
import { FileRunStrip } from "./components/FileRunStrip";
import { FallbackStrip } from "./components/FallbackStrip";
import { ChatAccessButton } from "./components/ChatAccessButton";
import { ChatAccessCard } from "./components/ChatAccessCard";
import { NotWorkingCard } from "./components/NotWorkingCard";
import { useNotWorkingActions } from "./lib/useNotWorkingActions";
import { raiseLimitSection } from "./lib/notWorking";
import { PowerConsentStrip, PowerMoveCard } from "./components/PowerConsentStrip";
import { SignInStrip } from "./components/SignInStrip";
import { VaultChangeFailedStrip } from "./components/VaultChange";
import { ConversationTitle } from "./components/ConversationTitle";
import { CommandPalette } from "./components/CommandPalette";
import { TaskEditor } from "./components/tasks/TaskEditor";
import { newTaskDefaults } from "./components/calendar/views/runwayLogic";
import { MeetingsView } from "./components/meetings/MeetingsView";
import { MoodsView } from "./components/moods/MoodsView";
import { MailView } from "./components/mail/MailView";
import { PeopleView } from "./components/people/PeopleView";
import { HandedPageDialog } from "./components/imports/SaveLinkDialog";
import { MeetingDialog } from "./components/people/MeetingDialog";
import { peopleBadgeCount, useContactsAttention } from "./components/people/useContactsAttention";
import { useOwedMeetings } from "./components/people/useOwedMeetings";
import { useReachOut } from "./components/people/useReachOut";
import { forgetAllDrafts } from "./lib/meetingDrafts";
import { forgetAllMergeOffers } from "./lib/mergeOffers";
import { Composer } from "./components/Composer";
import { QueuedMessages } from "./components/QueuedMessages";
import { ContextMeter } from "./components/ContextMeter";
import { RetrievalExplainPanel } from "./components/RetrievalExplainPanel";
import { DevView } from "./components/DevView";
import { DocumentsView } from "./components/DocumentsView";
import { FocusView } from "./components/FocusView";
import type { CalendarAsk, EventAsk } from "./lib/calendarAsk";
import { HelpOverlay } from "./components/HelpOverlay";
import { OpenTargets } from "./components/OpenTargets";
import { LockScreen } from "./components/LockScreen";
import { ProjectView } from "./components/ProjectView";
import { ModsRoute } from "./components/mods/ModsRoute";
import { ModKeyAsks } from "./components/mods/ModKeyAsk";
import { ModNoticeStrips } from "./components/mods/ModNoticeStrips";
import { PinboardMoveStrips } from "./components/mods/PinboardMoveStrips";
import { ModsAppStrips } from "./components/mods/ModsStrips";
import { TeachView } from "./components/TeachView";
import { Sidebar } from "./components/Sidebar";
import { SettingsView } from "./components/SettingsView";
import { SetupFlow } from "./components/onboarding/SetupFlow";
import { CONNECTOR_ANCHORS, type SettingsTab } from "./components/settings/registry";
import { connectorFoldKey, writeFold } from "./lib/foldPrefs";
import { readConnectorGrouping } from "./lib/connectorGrouping";
import { SettingsPendingProvider } from "./lib/settingsPending";
import { RecordAsk } from "./components/RecordAsk";
import { UpdateBanner } from "./components/UpdateBanner";
import { VaultCurtain } from "./components/VaultCurtain";
import { VaultOpenError } from "./components/VaultOpenError";
import { FreshStartStrip } from "./components/OldVaults";
import { DeletedVaultNotice } from "./components/VaultRecovery";
import { VaultUnlock } from "./components/VaultUnlock";
import { WhatsNew } from "./components/WhatsNew";
import { Callout, ErrorBoundary, Modal, Skeleton } from "./components/ui";
import { ListNotice } from "./components/ListNotice";
import { HelpContext } from "./lib/help";
import type { MailListName, Target } from "./lib/targets";
import { ReaderProvider } from "./lib/reader";
import { useModCalendarSyncRuns } from "./components/mods/useModCalendarSync";
import { ModPageHooksHost } from "./components/mods/ModPageHooksHost";
import { ModTabHost } from "./components/mods/ModTabHost";
import { BriefingProvider } from "./lib/briefing";
import { BriefingPanel } from "./components/BriefingPanel";
import { DocumentEditorHost, DocumentEditorPage } from "./components/docEditor/DocumentEditorHost";
import { takeLanguagePlace } from "./lib/changeLanguage";
import { LeftSaving } from "./components/docEditor/LeftSaving";
import { beforeLosingText, newDocument } from "./lib/docEditor/shown";
import { screenIs } from "./lib/ownRecord";
import { openAction, useOpenRequests } from "./lib/openAnywhere";
import { readPreviewFontsWhenQuiet } from "./components/look/previewFonts";
import { readBriefingFloat, writeBriefingFloat } from "./lib/briefingPrefs";
import { installAxisScrollNormalizer } from "./lib/scrollAxis";
import { useResizable } from "./lib/useResizable";
import { CollapseTab } from "./components/CollapseTab";
import { useChatStream, type AccessAnswer } from "./lib/useChatStream";
import { useSendQueue } from "./lib/useSendQueue";
import { useProjectChat } from "./lib/useProjectChat";
import { useLocalLlmStatus } from "./lib/useLocalLlmStatus";
import { aiReady as deriveAiReady } from "./lib/aiGate";
import { answering, whileAnswering } from "./lib/chatAnswering";
import { offerVoiceSettings } from "./lib/dictation/controller";
import { offerPowerSettings } from "./lib/powerSaving";
import { offerMeetingsTab } from "./lib/recording";
import { isNewChatTrigger } from "./lib/chatSession";
import { useUpdater } from "./lib/useUpdater";
import { useSettingsOnRouteChange } from "./lib/useSettingsOnRouteChange";
import { useExternalLinks } from "./lib/useExternalLinks";
import { useFollowFileRun } from "./lib/fileRun";
import { useFollowSignIns } from "./lib/signInPages";
import { followStoredPrefs, hydrateStoredPrefs } from "./lib/storedPrefs";
import { isDevBuild } from "./lib/capabilities";
import {
  isModsRoute,
  isModView,
  isReachable,
  navigateTarget,
  PINBOARD_VIEW,
  useNav,
  type View,
} from "./lib/nav";
import { useModRows } from "./lib/modRows";
import { useAddToMod } from "./lib/addToMod";
import { useShowPlace } from "./lib/showPlace";
import { usePilotHandover } from "./lib/pilotHandover";

const LAST_SEEN_VERSION_KEY = "pm:lastSeenVersion";
import {
  appLockStatus,
  createConversation,
  deleteConversation,
  getMessages,
  getSettings,
  aiProviderStatus,
  listConversations,
  onFocusTalk,
  listSharedVaults,
  lockApp,
  markActivity,
  onBriefingWindowClosed,
  onDocumentLanded,
  onDriveSync,
  onLocalSync,
  onOneDriveSync,
  onMainNavigate,
  onVaultAcquired,
  onVaultCurtain,
  onVaultFault,
  openCalendarWindow,
  localBetterFitNotice,
  onVaultMetaWarning,
  driveStatus,
  resumeDriveSync,
  resumeRebuild,
  resumeLocalFolderSync,
  resumeOneDriveSync,
  reviewQueueCount,
  onWatchChanged,
  promoteEntry,
  switchToLargerChatModel,
  setConversationProject,
  setHelpMode,
  vaultLockStatus,
  vaultStatus,
} from "./lib/ipc";
import type {
  AiProviderStatus,
  CalendarEvent,
  EventAt,
  Conversation,
  HandedPage,
  OwedMeeting,
  Settings,
  SharedVaultAd,
  SyncEvent,
  VaultLockStatus,
  VaultStatus,
  WebChoice,
} from "./lib/types";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  proposeOnArrival,
  resetArrivalProposals,
  runProposalsAfterSync,
} from "./lib/reviewProposals";
import { whenAppOpens } from "./lib/appLock";
import { onDocumentsLanded, resetDocumentFeed } from "./lib/documentFeed";
import { useDocumentsLeft } from "./lib/documentWrites";
import { subscribeUntilCleanup } from "./lib/subscribe";
import { onTeardown } from "./lib/teardown";
import { VaultJoin } from "./components/VaultJoin";
import { markJustJoinedVault } from "./lib/joinedVault";
import { useUserTime } from "./theme";
import { useRegionLocale } from "./kit/lib/region";
import { say } from "./kit/lib/words";

/**
 * Read the user-content UI prefs — per-project milestone sorts, hidden calendars, dismissed backup
 * banners — out of the encrypted store, and tell the already-mounted surfaces to re-read.
 *
 * NOT a mount effect. `AppState::conn()` errors while the vault is locked, so `get_pref` rejects
 * until the store is open; this is called from each path that has just proved it IS open (boot past
 * the gates, unlock, and acquiring the writer baton). `hydrateStoredPrefs` is one-shot and
 * idempotent, so the repeats cost nothing and a rejected attempt is simply retried by the next path
 * — a passphrase vault that boots locked would otherwise spend the whole session on defaults.
 *
 * The announce is what corrects surfaces that already rendered a default: Sidebar and CalendarView
 * both subscribe to `pm:settings-changed` for the hidden-calendar set, and ProjectView does the same
 * for the milestone prefs.
 */
function hydratePrefs(): void {
  void hydrateStoredPrefs()
    .then(() => {
      window.dispatchEvent(new Event("pm:settings-changed"));
    })
    .catch(() => {
      /* store not open — the next session-ready path retries */
    });
}

export default function App() {
  // Every time and number under here is written anew when the region format changes.
  useRegionLocale();
  const [loading, setLoading] = useState(true);
  const [aiReady, setAiReady] = useState(false);
  // What the first set-up finds, and where it was left.
  const [firstStatus, setFirstStatus] = useState<AiProviderStatus | null>(null);
  const takeStatus = (status: AiProviderStatus) => {
    const ready = deriveAiReady(status);
    setFirstStatus(status);
    setAiReady(ready);
    return ready;
  };
  // The optional biometric app-lock (soft UI gate). Locked at launch when the user has
  // turned it on; lifted once the OS verifies them (see LockScreen). The store is already
  // decrypted regardless — this only withholds the window.
  const [locked, setLocked] = useState(false);
  // The vault unlock gate: a passphrase vault that booted without a cached key on this
  // profile. This gates *real* decryption (the DB is closed until unlocked), so it sits
  // ahead of everything that touches the store.
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [vaultNeedsUnlock, setVaultNeedsUnlock] = useState(false);
  // Cooperative single-writer state for a shared vault: when another profile is the
  // active writer, `vaultLock.active` is false and the curtain shows over everything.
  const [vaultLock, setVaultLock] = useState<VaultLockStatus | null>(null);
  // Shared vaults other accounts advertised on this PC (issue #337). A fresh profile
  // (no key yet, still on its own device vault) gets the join offer ahead of
  // onboarding; skipping falls through for this launch only, so a one-tap join is
  // never permanently buried.
  const [sharedOffers, setSharedOffers] = useState<SharedVaultAd[]>([]);
  const [joinSkipped, setJoinSkipped] = useState(false);
  const [curtainReason, setCurtainReason] = useState<"other-active" | "handed-off">("other-active");
  // A non-blocking notice when a vault's metadata was repaired on open (M-3): a downgraded
  // encryption policy PM forced back on, or a failed integrity check. Dismissible.
  const [metaWarning, setMetaWarning] = useState<string | null>(null);
  // The one line a list's first edit says when it left saved models out (Q7): a neutral, dismissible
  // notice, never the error banner.
  const [listNotice, setListNotice] = useState<string | null>(null);
  // PM lost access to the shared vault folder MID-SESSION (`vault://fault` — the store
  // closed, or the writer-lock heartbeat started failing while open handles still work).
  // A dismissible banner naming the real problem, so it never masquerades as "locked"
  // until the next relaunch surprises the user (issue #343). Fixed from Settings → Data & Security.
  const [vaultFaultNotice, setVaultFaultNotice] = useState<string | null>(null);
  // A change of PM's language loads this page again: the screen it was made on is opened again.
  const [languageFrom] = useState(takeLanguagePlace);
  const [runningSetup, setRunningSetup] = useState(languageFrom === "setup-again");
  const languageSection =
    languageFrom === "settings"
      ? "sec-general-language"
      : languageFrom === "developer"
        ? "sec-dev-languages"
        : null;
  const [showSettings, setShowSettings] = useState(languageSection !== null);
  // The Settings page the next open lands on. Every way in names one (`openSettings`), so a deep link
  // (a mod paused for developer mode points at "developer") never leaves the NEXT plain open there.
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(
    languageFrom === "developer" ? "developer" : "general",
  );
  // An element on that page to scroll to ("Edit my list" lands on the role's own list); cleared by
  // every other way in, for the same reason as the tab.
  const [settingsSection, setSettingsSection] = useState<string | null>(languageSection);
  const openSettings = (tab: SettingsTab = "general", section: string | null = null) => {
    setSettingsTab(tab);
    setSettingsSection(section);
    setShowSettings(true);
  };
  useEffect(() => readPreviewFontsWhenQuiet(), []);
  // Voice input in a text box, without a speech model yet: the way to where one is downloaded.
  useEffect(() => offerVoiceSettings(() => openSettings("voice")), []);
  // The leaf in the title bar, on any screen.
  useEffect(() => offerPowerSettings(() => openSettings("power")), []);
  const closeSetupAgain = () => {
    setRunningSetup(false);
    refreshSettings();
  };
  const [view, setView] = useState<View>("focus");
  // The recording sign in the title bar, on any screen: the way to its tab.
  useEffect(() => offerMeetingsTab(() => setView("meetings")), []);
  useEffect(() => screenIs(showSettings ? "settings" : view), [view, showSettings]);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  /** A file to highlight when the project opens (set by the command palette). */
  const [selectedDocId, setSelectedDocId] = useState<number | null>(null);
  /** A chat turn to scroll to and flash after a chat citation navigates here (card 7E PR3). The
   *  `nonce` bumps on every click so re-clicking the same citation re-fires the jump. */
  const [focusTurn, setFocusTurn] = useState<{ id: number; nonce: number } | null>(null);
  const [reviewCount, setReviewCount] = useState(0);
  /** A better-fitting local model is available (#437). Drives the quiet dot on the sidebar's
   *  Settings row and on Settings' own Local AI tab; cleared the moment it's dismissed. */
  const [betterFit, setBetterFit] = useState(false);
  const [sheetsNudge, setSheetsNudge] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  /** A calendar event the search palette jumped to, for the Calendar tab to show once (#1047);
   *  cleared as it's taken, so coming back to the tab later doesn't jump again. */
  const [calendarReveal, setCalendarReveal] = useState<{
    event: CalendarEvent;
    nonce: number;
  } | null>(null);
  /** A person the palette (and later the meeting dialog) jumped to, for the People tab to show
   *  once; cleared as it's taken, like the Calendar's. A uid that names nobody opens the tab with
   *  nothing selected. */
  const [peopleReveal, setPeopleReveal] = useState<{ uid: string; nonce: number } | null>(null);
  // What the palette's "Do" rows asked for, each taken once by what draws it: a new task's title,
  // and a new event's and a new person's for their tabs.
  const [newTask, setNewTask] = useState<string | null>(null);
  const [eventAdd, setEventAdd] = useState<{
    title: string;
    at?: EventAt;
    said?: string;
    nonce: number;
  } | null>(null);
  // An event the Focus box moves after a yes there, or that is put back from the assistant's list (#1447):
  // the Calendar tab does it, once.
  const [eventAsked, setEventAsked] = useState<{ ask: EventAsk; nonce: number } | null>(null);
  const [personAdd, setPersonAdd] = useState<{ name: string; nonce: number } | null>(null);
  // An event not yet opened (the calendars were still being read) goes with the Calendar: it must
  // not open on a later visit, when nobody asked.
  useEffect(() => {
    if (view !== "calendar") setEventAdd(null);
  }, [view]);
  // The meetings owed a "who did you meet?" answer: one read for the Focus tab's panel, the People row's
  // badge and the top of the People tab. Only once the store is open past every gate; re-read whenever
  // the open tab changes (PM works it out when it looks), on a calendar sync and on a people change.
  const storeOpen = !loading && !vaultNeedsUnlock && !vault?.fault && vaultLock?.active !== false;
  const owedMeetings = useOwedMeetings(storeOpen, view);
  // Who it is time to be in touch with: the same badge, and the top of the People tab.
  const toReach = useReachOut(storeOpen, view);
  // Google Contacts: the "Changes to check" count joins the People badge, an account Google signed
  // out lights Settings' dot, and opening People (or coming back to the window) nudges the sync.
  const contactsAttention = useContactsAttention(storeOpen, view);
  // What a "who did you meet?" card was given and not yet saved holds people's names and a note: it
  // goes when the store closes behind a lock, as the rest of the people data does.
  // The dialog's own list of guests goes with them, so it never comes back over a store that has
  // answered some of those meetings in the meantime.
  /** The meetings the dialog is showing, when it is open (Review on the People tab). */
  const [meetingDialog, setMeetingDialog] = useState<OwedMeeting[] | null>(null);
  useEffect(() => {
    if (!storeOpen) {
      forgetAllDrafts();
      forgetAllMergeOffers();
      setMeetingDialog(null);
    }
  }, [storeOpen]);

  function openPerson(uid: string) {
    setPeopleReveal({ uid, nonce: Date.now() });
    setView("people");
  }

  function openProject(project: string, focusDocId?: number) {
    setSelectedProject(project);
    setSelectedDocId(focusDocId ?? null);
    setView("project");
  }

  // The open project's scoped chat session. Lifted here (not inside ProjectView) so the left
  // sidebar can list this project's conversations like the global chat, while ProjectView renders
  // the active thread — both read one source (board card 7E). Dormant when no project is open.
  const projectChat = useProjectChat(selectedProject);
  const inProject = view === "project" && selectedProject != null;

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  // Live mirror of activeId for async callbacks that outlive a render: a streaming
  // send must not write its result into a conversation the user has since left.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // Cold start primes the most-recent conversation as active but defers fetching its messages until
  // the first chat-view open (F-09) — the landing view is Focus, so they'd be off-screen anyway.
  const primedConvId = useRef<number | null>(null);
  const chatPrimeLoaded = useRef(false);
  // The on-screen conversation's row (for the editable title header); null on a fresh, unsent chat.
  const activeConv = conversations.find((c) => c.id === activeId) ?? null;
  // The conversation whose header title a sidebar row's Rename asked to edit. It names the chat and
  // not a bare flag, so the title of the chat that is still loading can't start editing in its place.
  const [renameId, setRenameId] = useState<number | null>(null);
  // A request that never got its chat on screen (the select failed, or the user went elsewhere first)
  // is dropped once another chat is active, so it can't start editing a title unprompted later.
  useEffect(() => {
    setRenameId((r) => (r !== null && activeId !== null && activeId !== r ? null : r));
  }, [activeId]);
  // Chat send/stream state lives in a shared hook so the global chat and the
  // per-project chat can't drift apart (see useChatStream). The guard key is the
  // conversation currently on screen.
  const chat = useChatStream(() => activeIdRef.current);
  // Type-ahead (#152). Wraps `handleSend` (hoisted below) so messages typed while a reply streams
  // queue up and go one at a time — the backend's strict alternation is non-negotiable.
  const queue = useSendQueue(
    (text, web) => handleSend(text, web),
    () => answering(activeIdRef.current),
  );

  /** Leaving the conversation on screen: drop the in-flight stream's UI AND anything queued for it.
   *  One function rather than two calls at each site — a queued message delivered into whatever chat
   *  the user opened next is worse than losing it, and that is exactly what a missed call would do. */
  function leaveConversation() {
    chat.clearTransient();
    queue.clear();
  }
  // Live local-endpoint status for the chat provider surfaces (sidebar Local line, composer chip,
  // per-message provenance). One instance, shared down — the "subscribe once" rule (#297 PR6).
  const localAi = useLocalLlmStatus(aiReady);
  const update = useUpdater();
  const { entries: navEntries, resolved: nav } = useNav();
  // If the open tab goes away entirely — developer mode switched off, a Depth change that leaves it
  // out (Glance's Teach and Map) — fall back to Focus so the user is never stranded on a
  // view with no nav entry and no palette destination. A tab the user HID stays: it's still in Ctrl
  // K, which is how they got there. A mod's tab is only "gone" once the mods have been read: when the
  // store re-opens the provider empties the rows until the new read lands, and the tab must survive
  // that gap (ModTab draws its own Loading panel meanwhile).
  const { loaded: modsLoaded } = useModRows();
  // "Show on map" on a record in People: the press waits here for the map's tab to open.
  const showPlace = useShowPlace({
    view,
    open: storeOpen && !locked,
    onOpen: setView,
  });
  // "Add to" on a repeating event in the Calendar, the same way.
  const addToMod = useAddToMod({
    view,
    open: storeOpen && !locked,
    onOpen: setView,
  });
  // What an auto-installed mod (the Map, once it is one) leaves for this device to carry over.
  usePilotHandover();
  useEffect(() => {
    if (!isReachable(view, navEntries, nav, modsLoaded)) setView("focus");
  }, [view, navEntries, nav, modsLoaded]);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const [helpMode, setHelpModeState] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  // The zone the backend counts days in, kept current (UserTimeContext re-reads it after each write
  // and on focus), where `settings` is read only at mount and when Settings closes (#1172).
  const { timeZone: userZone } = useUserTime();

  // Load settings (help-mode preference + the active models for the sidebar tag).
  // Toggling help mode writes through immediately; `refreshSettings` re-reads after
  // the Settings dialog closes so the sidebar tag reflects any model change.
  const refreshSettings = useCallback(() => {
    getSettings()
      .then((s) => {
        setHelpModeState(s.help_mode);
        setSettings(s);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshSettings();
  }, [refreshSettings]);
  // A chat or background walk that marks rows not working (and a list edit) changes what the footer's
  // model name and "+N" say; Settings is not mounted to hear it. Settings only: never help mode.
  useSettingsOnRouteChange(setSettings);

  const updateHelpMode = useCallback((enabled: boolean) => {
    setHelpModeState(enabled);
    void setHelpMode(enabled).catch(() => {});
  }, []);

  // Ctrl/Cmd+K toggles the command palette from anywhere (spec §4 — jump
  // anywhere in a couple of keystrokes) — except over another dialog: jumping away would unmount
  // the view behind it, and with it whatever that dialog held (an event editor's unsaved changes).
  //
  // A dev build also reloads on Ctrl/Cmd+R or F5, as WebView2 does by itself on Windows: Linux's
  // WebKitGTK has no reload key, and live tests reload (#884). Not over a dialog, for the same reason,
  // and not while typing in a field: a reload runs no unmount, so a debounced save still waiting (the
  // Pinboard's, 500 ms after the last key) would be lost.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((open) => (open ? false : !isAnyDialogOpen()));
      }
      const reloadKey =
        (e.key === "F5" && !e.ctrlKey && !e.metaKey && !e.altKey) ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "r");
      if (isDevBuild && reloadKey && !e.repeat && !isAnyDialogOpen() && !isTypingTarget(e.target)) {
        e.preventDefault();
        beforeLosingText("restart", () => window.location.reload());
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // External links open in the system browser. Extracted to a hook because the briefing window's
  // root (PopoverRoot) is not App and needs the same interception — see useExternalLinks.
  useExternalLinks();

  // Browser sign-ins waiting, followed from launch so none starts before anything is listening;
  // `SignInStrip` shows them (see signInPages).
  useFollowSignIns();
  // The same for an export or a backup to a file, which `FileRunStrip` shows.
  useFollowFileRun();

  // Idle-gate seam (F-08): treat ANY real interaction as active use, so idle-gated background jobs
  // (chat indexer, summary/title/prefs reconcile, backup, activity rollup, flag scan) back off while
  // the user reads/triages/edits — not only on chat sends + ingest, which was the whole starved
  // signal. Leading-edge throttle: at most one tiny IPC every 30s of continuous interaction, well
  // under the smallest 60s idle gate. Discrete intent events only (pointerdown / keydown / wheel) —
  // deliberately NOT pointermove, so idle mouse-drift doesn't read as active; `wheel` covers
  // scroll-while-reading. Passive + capture so it observes even when a child stops propagation, and
  // never blocks or preventDefaults. Mounted unconditionally: marking activity while locked is
  // harmless because every scheduler is independently gated on the vault being open + ready.
  useEffect(() => {
    let last = 0;
    const ACTIVITY_THROTTLE_MS = 30_000;
    const bump = () => {
      const now = Date.now();
      if (now - last < ACTIVITY_THROTTLE_MS) return;
      last = now;
      void markActivity().catch(() => {});
    };
    const opts = { capture: true, passive: true } as const;
    window.addEventListener("pointerdown", bump, opts);
    window.addEventListener("keydown", bump, opts);
    window.addEventListener("wheel", bump, opts);
    return () => {
      window.removeEventListener("pointerdown", bump, opts);
      window.removeEventListener("keydown", bump, opts);
      window.removeEventListener("wheel", bump, opts);
    };
  }, []);

  // Auto-open "What's New" once after the app updates to a version the user
  // hasn't seen yet. We persist the last-seen version so it shows exactly once
  // per upgrade; opening it (or closing the auto-shown one) marks it seen.
  useEffect(() => {
    void (async () => {
      try {
        const version = await getVersion();
        setAppVersion(version);
        const lastSeen = localStorage.getItem(LAST_SEEN_VERSION_KEY);
        if (lastSeen === null) {
          // A brand-new profile has no "what's new" — everything is new. Record the
          // version silently so only genuine upgrades open the modal (it used to fire
          // on every fresh profile, papering over an empty first launch — issue #337).
          localStorage.setItem(LAST_SEEN_VERSION_KEY, version);
        } else if (lastSeen !== version) {
          setShowWhatsNew(true);
        }
      } catch {
        /* non-Tauri context or version unavailable — skip */
      }
    })();
  }, []);

  function closeWhatsNew() {
    setShowWhatsNew(false);
    if (appVersion) localStorage.setItem(LAST_SEEN_VERSION_KEY, appVersion);
  }

  useEffect(() => {
    void (async () => {
      try {
        // These boot reads are independent, so fetch them in ONE parallel batch rather than serial
        // round-trips behind each other (F-09). AI readiness is NOT in this batch: `ai_provider_status`
        // reads the encrypted store (onboarding flag + local-endpoint settings), which isn't open
        // until past the locked/curtained/fault/needs-unlock gates below — so it's read after them.
        // The gate ORDER is preserved exactly.
        const [appLocked, vs, writerLock, offers] = await Promise.all([
          appLockStatus().catch(() => null),
          vaultStatus().catch(() => null),
          vaultLockStatus().catch(() => null),
          listSharedVaults().catch(() => []),
        ]);
        setSharedOffers(offers);
        // Resolve the launch lock before the first paint so locked content never flashes.
        if (appLocked?.locked) setLocked(true);
        // A passphrase vault with no cached key on this profile boots locked (the store can't open
        // until unlocked), so defer the store-backed load until it is.
        setVault(vs);
        // The backend carries this rather than emitting it, because a vault that opens from a cached
        // key does so before this component exists to hear `vault://meta-warning`. Set before the
        // gates below return, so the banner still shows on a locked or faulted boot.
        const toSay = [vs?.meta_warning, vs?.notice].filter(Boolean).join(" ");
        if (toSay) setMetaWarning(toSay);
        // Another profile may already be the active writer of a shared vault — then this instance is
        // curtained (its store closed). That takes priority over the unlock prompt (the key is
        // cached; the vault just isn't ours to write right now).
        setVaultLock(writerLock);
        if (writerLock && !writerLock.active) return;
        // The store failed to open at boot (a transient file lock, a denied/gone pointed root,
        // disk I/O) — the open-error gate renders from `vault.fault` and offers the matching way
        // out (Retry / Repair access / detach). Checked before `needs_unlock` because a device
        // vault has no passphrase to prompt for. The store is closed, so skip the load below.
        if (vs?.fault) return;
        if (vs?.needs_unlock) {
          setVaultNeedsUnlock(true);
          return;
        }
        // Store is open past every gate — read AI readiness: a cloud key, a configured local
        // endpoint, or a prior "set up AI later" (#295). Existing keyed users pass on the key.
        hydratePrefs();
        const ready = takeStatus(await aiProviderStatus());
        // Defer the primed conversation's getMessages off the first-paint path (the landing view is
        // Focus, so those messages aren't shown yet); loaded lazily on first chat open (F-09).
        if (ready) await refreshConversations(true, true);
      } catch (e) {
        chat.setError(String(e));
      } finally {
        setLoading(false);
      }
    })();
    // The boot sequence: `chat` and `refreshConversations` get fresh identities every render, so
    // listing them would re-run the whole vault-gate + AI-readiness load on each one.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once, at boot
  }, []);

  // The app lock's switch is in the store, so a boot with the store closed couldn't ask: without this its
  // lock screen never came, while PM's own half went on refusing as locked.
  // The pop-out Calendar can unlock PM too.
  useEffect(() => whenAppOpens(() => setLocked(false)), []);
  async function followAppLock() {
    const lock = await appLockStatus().catch(() => null);
    if (lock?.locked) setLocked(true);
  }

  // Once the vault is unlocked, load what the locked boot deferred.
  async function completeUnlock() {
    setVaultNeedsUnlock(false);
    setLoading(true);
    try {
      const vs = await vaultStatus().catch(() => null);
      setVault(vs);
      // What putting the vault right came to, if it was that.
      if (vs?.notice) setMetaWarning([vs.meta_warning, vs.notice].filter(Boolean).join(" "));
      // The boot effect's gates: "Try again" on a vault whose key isn't kept here ends with it locked.
      if (vs?.fault) return;
      if (vs?.needs_unlock) {
        setVaultNeedsUnlock(true);
        return;
      }
      // The store is open: a vault-status failure is tolerated (null), an ai-provider-status failure
      // surfaces via catch.
      await followAppLock();
      const status = await aiProviderStatus();
      // The locked boot skipped this — a passphrase vault reaches its stored prefs only here.
      hydratePrefs();
      const ready = takeStatus(status);
      // Unlocked after a take-over: this window was ready before, so the launch's own resume is spent.
      if (ready) void resumeRebuild().catch(() => {});
      // Passphrase-vault cold start also lands on Focus, so defer messages identically (F-09).
      if (ready) await refreshConversations(true, true);
    } catch (e) {
      chat.setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  // Took the shared vault over (baton acquired): lift the curtain and load the store-backed state it
  // had withheld. The backend reopened the store, unless the account that had it meanwhile changed the
  // passphrase: then it is locked, exactly as at a launch without a key.
  async function becomeActiveWriter() {
    setLoading(true);
    try {
      // The boot effect's gates, in its order, before anything that needs the store.
      const [writerLock, vs] = await Promise.all([
        vaultLockStatus().catch(() => null),
        vaultStatus().catch(() => null),
      ]);
      setVault(vs);
      setVaultLock(writerLock);
      if (writerLock && !writerLock.active) return;
      if (vs?.fault) return;
      setVaultNeedsUnlock(vs?.needs_unlock ?? false);
      if (vs?.needs_unlock) return;
      await followAppLock();
      const status = await aiProviderStatus();
      // A curtained boot returned before the gates, so this instance may not have hydrated yet.
      hydratePrefs();
      const ready = takeStatus(status);
      // A Rebuild the hand-off cut off goes on now, not at the next launch. A no-op without one.
      if (ready) void resumeRebuild().catch(() => {});
      if (ready) await refreshConversations(true);
    } catch (e) {
      chat.setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  // Writer-lock events: the curtain drops when another profile takes over, and lifts when
  // this instance (re)acquires the baton.
  useEffect(() => {
    const offs = [
      subscribeUntilCleanup(() =>
        onVaultCurtain((e) => {
          // The backend has just closed the store under us (`lock_session::close_store`) while this
          // webview keeps running, so drop the arrival work aimed at it BEFORE anything else: a
          // queued proposal batch would otherwise retry every 1.5 s against a closed store for as
          // long as the curtain is up. Deliberately NOT `proposalCache` — the baton comes back to
          // the SAME vault, so clearing it would re-bill suggestions already paid for on every
          // hand-off. Nothing is owed on `vault://fault`: that path records and emits, but leaves
          // the store open.
          resetArrivalProposals();
          resetDocumentFeed();
          setCurtainReason(e.reason);
          vaultLockStatus()
            .then(setVaultLock)
            .catch(() => {});
        }),
      ),
      subscribeUntilCleanup(() => onVaultAcquired(() => void becomeActiveWriter())),
    ];
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- subscribe once for the app's life
  }, []);

  // M-3: surface the backend's non-blocking warning when a vault's metadata was repaired on open.
  useEffect(
    () => subscribeUntilCleanup(() => onVaultMetaWarning((message) => setMetaWarning(message))),
    [],
  );

  // Issue #343: surface a mid-session loss of access to the vault folder the moment the
  // backend notices it, instead of a wall of "the vault is locked" errors.
  useEffect(
    () => subscribeUntilCleanup(() => onVaultFault((fault) => setVaultFaultNotice(fault.message))),
    [],
  );

  // The always-on-top briefing is a real OS window Rust owns, and it can be dismissed from places
  // this webview never sees — its own ✕, or the tray icon being switched off. Follow that back into
  // the pref, or "Floating briefing" would keep reading "Always on top" with nothing on screen and
  // would re-open the window on the next launch. App scope, not Settings: the window can be closed
  // while Settings isn't even open. Mounted here it lives for the app's whole run.
  useEffect(
    () =>
      subscribeUntilCleanup(() =>
        onBriefingWindowClosed(() => {
          if (readBriefingFloat() === "onTop") writeBriefingFloat("off");
        }),
      ),
    [],
  );

  // While curtained, poll the lock so the holder going stale surfaces the force-take option.
  useEffect(() => {
    if (vaultLock?.active !== false) return;
    // One question at a time: on a share that has gone, an answer can take for ever.
    let asking = false;
    const id = setInterval(() => {
      if (asking) return;
      asking = true;
      vaultLockStatus()
        .then(setVaultLock)
        .catch(() => {})
        .finally(() => (asking = false));
    }, 2500);
    return () => clearInterval(id);
  }, [vaultLock?.active]);

  async function refreshConversations(selectFirst = false, deferMessages = false) {
    const list = await listConversations();
    setConversations(list);
    // Auto-select a GLOBAL chat: the Chats tab's Global-chats section lists only unscoped chats, so
    // selecting a project-scoped one would open a conversation with no visible row to match it.
    // Falls back to the newest of anything when there are no global chats at all.
    const first = globalChats(list)[0] ?? list[0];
    if (selectFirst && first) {
      if (deferMessages) {
        // Prime the selection (so the title header renders) but skip the getMessages round-trip; the
        // one-shot effect below loads it when chat is first opened (F-09). Every other caller passes
        // deferMessages=false and loads eagerly, exactly as before.
        setActiveId(first.id);
        primedConvId.current = first.id;
      } else {
        await selectConversation(first.id);
      }
    }
  }

  /** Documents, at the files that wait to be reviewed. */
  const [reviewAsk, setReviewAsk] = useState(0);
  const openReview = () => {
    setReviewAsk((n) => n + 1);
    setView("documents");
  };

  const refreshReviewCount = useCallback(async () => {
    try {
      setReviewCount(await reviewQueueCount());
    } catch {
      /* count is a hint; ignore failures */
    }
  }, []);

  // Keep Documents' number in the sidebar current as the user moves around the app.
  useEffect(() => {
    if (aiReady) void refreshReviewCount();
  }, [aiReady, view, refreshReviewCount]);

  // New entries of a watched document wait too, and are answered in Documents and on a project's page.
  useEffect(
    () => subscribeUntilCleanup(() => onWatchChanged(() => void refreshReviewCount())),
    [refreshReviewCount],
  );

  // A calendar delete waiting out its Undo when the window reloaded is picked up here, whatever tab
  // PM opens on (it opens on Focus): otherwise how it ended would only be heard if the Calendar tab
  // was opened within its Undo window. Its notice waits for that tab, however late (#884).
  useEffect(() => {
    if (aiReady) watchHeldDeletes();
  }, [aiReady]);

  // Install the live document-arrival listener once for the whole app, and count the badge up as
  // files land. Mounted here rather than in a view because arrivals keep coming while the Documents
  // list isn't on screen: the store buffers them either way, but the subscription itself has to
  // outlive any single tab. Unconditional: rows appearing is not an AI
  // feature, so it must not sit behind `aiReady` the way the proposal run does.
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let cancelled = false;
    void onDocumentLanded().then((un) => {
      if (cancelled) un();
      else unlisten = un;
    });
    const off = onDocumentsLanded(() => void refreshReviewCount());
    return () => {
      cancelled = true;
      unlisten?.();
      off();
    };
  }, [refreshReviewCount]);
  useDocumentsLeft(() => void refreshReviewCount());

  // Re-read the conversation roster on the way INTO the Chats tab, for the same reason as the badge
  // above: it is the only thing that keeps the tab's per-project chat counts honest.
  //
  // A chat started inside a project is created by `useProjectChat`, which refreshes its OWN scoped
  // list and has no way to reach this one — so the count beside that project sat stale until
  // something unrelated (a delete, a move, a restart) happened to refresh the roster. Re-reading on
  // entry fixes every such path at once rather than just the one we happen to have found, and the
  // counts are only rendered on this tab, so there is nowhere else for them to be wrong.
  useEffect(() => {
    if (!aiReady || view !== "chat") return;
    void refreshConversations();
    // And when the Focus box's lookups start a chat, or take an empty one away.
    const listening = onFocusTalk(() => void refreshConversations());
    return () => {
      void listening.then((stop) => stop()).catch(() => {});
    };
    // `refreshConversations` is redeclared every render, so listing it here would re-fire the effect
    // on every render rather than on arrival. Keyed on the tab, which is the actual trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiReady, view]);

  const refreshBetterFit = useCallback(async () => {
    try {
      setBetterFit((await localBetterFitNotice()) !== null);
    } catch {
      /* a suggestion is a nicety; a failure just means no dot */
    }
  }, []);

  // Whether any connected Google account predates the Sheets permission. Drive accounts linked since
  // it shipped request it in the FIRST consent, so this only ever fires for older ones — and for them
  // the notice lived on a Connectors row you had no reason to revisit after the initial index. It
  // carries the same quiet dot as the local-model suggestion, so it can be noticed from the sidebar.
  const refreshSheetsNudge = useCallback(async () => {
    try {
      const st = await driveStatus();
      setSheetsNudge(st.accounts.some((a) => !a.has_sheets_scope));
    } catch {
      /* the dot is a nicety; a failure just means no dot */
    }
  }, []);

  // Same cadence as the review badge: re-read as the user moves around, so the dot appears without
  // needing a restart and disappears as soon as the suggestion is acted on or dismissed.
  useEffect(() => {
    if (aiReady) void refreshBetterFit();
  }, [aiReady, view, refreshBetterFit]);

  useEffect(() => {
    if (aiReady) void refreshSheetsNudge();
  }, [aiReady, view, refreshSheetsNudge]);

  // Resume a Drive sync interrupted by a previous close/crash mid-index. Runs once the vault is open
  // (aiReady implies an unlocked store), detached in the backend — already-indexed files survive, so
  // it just finishes the outstanding work. A no-op when there's nothing pending.
  useEffect(() => {
    if (aiReady) void resumeDriveSync().catch(() => {});
  }, [aiReady]);

  // Same for an interrupted OneDrive sync (independent connector, its own resume marker).
  useEffect(() => {
    if (aiReady) void resumeOneDriveSync().catch(() => {});
  }, [aiReady]);

  // Resume a rebuild interrupted by a previous close/crash. Like the connector resumes above, this one
  // genuinely CONTINUES the interrupted pass rather than restarting it (#371): each document the pass
  // committed carries its id, so the resumed run skips them and does only what was left — unless PM
  // updated in between and would now chunk differently, in which case it honestly rebuilds everything.
  // A no-op when there's nothing pending.
  useEffect(() => {
    if (aiReady) void resumeRebuild().catch(() => {});
  }, [aiReady]);

  // And an interrupted local-folder sync (board card 6, its own resume marker). The live filesystem
  // watcher is spawned separately at app setup; this just finishes any walk left mid-index by a close.
  useEffect(() => {
    if (aiReady) void resumeLocalFolderSync().catch(() => {});
  }, [aiReady]);

  // Drive, OneDrive, the watched folders and the calendars are read by a schedule in the backend
  // (`connector_schedule.rs`): a timer here stops when the window is closed to the tray.

  // Between full syncs, changes made in Google show within about half a minute (#884, F3), or ten
  // seconds with the Calendar tab open: while the window is on screen, a cheap check asks Google which calendars changed and fetches only those
  // (the backend spaces checks out and skips while a sync runs). Hidden or in the tray it pauses;
  // coming back into view or into focus checks at once. The views re-read on `calendar://synced`.
  // (A hook of its own now: the pop-out Calendar runs the same check.)
  useCalendarChangeCheck(aiReady, view === "calendar", onTeardown);
  // A mod's list the person keeps in Google Calendar (#1405): this window asks PM to send what changed.
  useModCalendarSyncRuns(aiReady, onTeardown);

  // Load the boot-primed conversation's messages the first time the user opens chat (F-09): cold
  // start primes the selection but defers this fetch off the first-paint path. Fires at most once.
  // The post-await `activeIdRef.current === target` guard is the correctness anchor — if a "+ New"
  // chat, an explicit sidebar/citation pick, or a focus-box "ask" (which spins up a new conversation
  // in the same tick) has since moved the active conversation, the primed messages are dropped
  // rather than overwriting what's on screen. `messages.length > 0` short-circuits the common case
  // where an explicit selectConversation already loaded a thread.
  useEffect(() => {
    if (view !== "chat" || chatPrimeLoaded.current) return;
    chatPrimeLoaded.current = true;
    const target = primedConvId.current;
    if (target == null || activeId !== target || chat.messages.length > 0) return;
    void getMessages(target)
      .then((msgs) => {
        if (activeIdRef.current === target) chat.setMessages(msgs);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once on first chat-view entry
  }, [view]);

  // Normalise wheel-scroll direction app-wide (installed once): a vertical wheel always scrolls
  // vertically, never getting translated into sideways motion over a horizontally-scrollable table.
  useEffect(() => installAxisScrollNormalizer(), []);

  // The pop-out Calendar (#1039) is a second window with its own copy of the stored preferences:
  // re-read a blob it wrote, before this window writes its own copy back over it.
  useEffect(() => followStoredPrefs(), []);

  // The pop-out Calendar's links to a project or the Pinboard's tab land here (popout.rs
  // `show_in_main`), and what the briefing window's Focus box asks for. Not while a dialog is open:
  // PM is in front, and it happens once that is closed. Through a ref, so the subscription is made once and always calls the current
  // `openProject`. What it accepts is `navigateTarget`'s say: the pop-out is another webview.
  const [askedTarget, setAskedTarget] = useState<{ target: Target; nonce: number } | null>(null);
  const navigateRef = useRef<
    (view: string, project?: string, person?: string, question?: string, target?: string) => void
  >(() => {});
  navigateRef.current = (to, project, person, question, thing) => {
    const target = navigateTarget(to, project, person, question, thing);
    if (target?.kind === "project") openProject(target.project);
    else if (target?.kind === "person") openPerson(target.uid);
    else if (target?.kind === "ask") void askInChat(target.question);
    else if (target?.kind === "open") setAskedTarget({ target: target.target, nonce: Date.now() });
    else if (target?.kind === "view") setView(target.view);
  };
  useEffect(
    () =>
      subscribeUntilCleanup(() =>
        onMainNavigate((to) =>
          onceNoDialogIsOpen(() =>
            navigateRef.current(to.view, to.project, to.person, to.question, to.target),
          ),
        ),
      ),
    [],
  );

  const [handedPage, setHandedPage] = useState<HandedPage | null>(null);
  // What a key or `pm --open` asked for (#1310), collected once PM is past every gate below. As Ctrl+K,
  // it changes nothing behind an open dialog, which would lose what that dialog holds: PM is in front,
  // and the person is looking at what they left. What's New holds nothing to lose, and is up by itself on
  // the first start of a new version.
  useOpenRequests(storeOpen && aiReady && !locked && !vault?.deleted_notice, (word) => {
    const asked = openAction(word, navEntries);
    // A page from the browser holds something too, so it waits for the dialog to close.
    if (asked?.kind === "save-link") {
      onceNoDialogIsOpen(() => setHandedPage(asked.page));
      return;
    }
    const action = isAnyDialogOpen() && !showWhatsNew ? null : asked;
    if (action?.kind === "view") setView(action.view);
    else if (action?.kind === "to-review") openReview();
    else if (action?.kind === "new-document") void newDocument();
  });

  // The left navigation sidebar's width (fraction of the window, so it stays proportional). It's
  // drag-resizable and snap-collapsible: drag the grip to the window edge and it hides behind a slim
  // reopen tab (see useResizable + CollapseTab).
  const leftBar = useResizable({
    storageKey: "pm.sidebar.frac",
    defaultFrac: 0.17,
    // Half the old 0.14 floor, so the bar can be dragged noticeably thinner before it bottoms out;
    // the snap-collapse still fires only once pinned at this minimum and dragged into the left edge.
    minFrac: 0.07,
    maxFrac: 0.32,
    edge: "right",
    collapsible: true,
  });

  // Filing suggestions are paid model calls, so both of the things that trigger them live here, at
  // app scope, where they run whatever tab is open. Triggered in the frontend rather than the backend
  // because the AI-suggestions switch is a localStorage preference with no backend consumer (see
  // reviewPrefs.ts); both entry points re-read it, so these listeners cost nothing when suggestions
  // are off. Silent and best-effort throughout — it's a convenience the user didn't explicitly ask
  // for at this moment, so it never raises an error of its own.
  //
  //   * EVERY DOCUMENT THAT LANDS is proposed for as it arrives, in small batches, so suggestions
  //     keep pace with the files rather than appearing all at once at the end. This covers the live
  //     filesystem watcher and drag-and-drop imports too — neither ends in a sync-finished event, so
  //     under the old wiring those files waited for the next sync (or for To review to be opened)
  //     before they got a suggestion, for no reason the user could perceive.
  //   * A SYNC FINISHING sweeps whatever the live path missed — anything queued from a previous
  //     session, files that landed before a model was linked, a batch that failed mid-drain.
  useEffect(() => {
    if (!aiReady) return;
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];
    const offArrivals = onDocumentsLanded(proposeOnArrival);
    const onSync = (e: SyncEvent) => {
      // `finished` now arrives once per RUN, not once per pass, so a sync with a folded-in request
      // no longer proposes twice — the first time over a half-built index.
      //
      // A stopped run is skipped outright: stopping is the user saying "that's enough for now", and
      // the terminal event fires on the cancel path too, so acting on it would answer Stop with the
      // largest unattended batch of paid model calls the queue can produce.
      // A run with nothing to report (`null`) was not stopped either.
      if (e.type === "finished" && !e.report?.cancelled) void runProposalsAfterSync();
    };
    for (const subscribe of [onDriveSync, onOneDriveSync, onLocalSync]) {
      void subscribe(onSync).then((un) => {
        // Unsubscribe immediately if the effect was torn down before this resolved.
        if (cancelled) un();
        else unlisteners.push(un);
      });
    }
    return () => {
      cancelled = true;
      offArrivals();
      for (const un of unlisteners) un();
    };
  }, [aiReady]);

  async function selectConversation(id: number) {
    activeIdRef.current = id; // adopt synchronously so a racing later selection wins the post-await guard
    setActiveId(id);
    leaveConversation(); // drop the in-flight stream's UI + queue from the conversation we're leaving
    const msgs = await getMessages(id);
    if (activeIdRef.current !== id) return; // a newer selectConversation landed mid-fetch — don't clobber it
    chat.setMessages(msgs);
  }

  function openChat(id: number) {
    setView("chat");
    void selectConversation(id);
  }

  function revealEvent(event: CalendarEvent) {
    setCalendarReveal({ event, nonce: Date.now() });
    setView("calendar");
  }

  /** The mail a line in the Focus box asks for, until the Mail tab has it. */
  const [mailAsk, setMailAsk] = useState<string | null>(null);
  /** The mail or the list a link leads to, until the Mail tab has opened it. */
  const [mailShown, setMailShown] = useState<number | MailListName | null>(null);
  /** Open a mail, or a list of it, in the Mail tab. */
  const openMailIn = (what: number | MailListName) => {
    setMailShown(what);
    setView("mail");
  };

  /** What a line in the Focus box asks of the calendar, after the person's yes there, or its undo. */
  function toCalendar(ask: CalendarAsk) {
    const nonce = Date.now();
    if (ask.kind === "add") setEventAdd({ title: ask.title, at: ask.at, said: ask.said, nonce });
    else setEventAsked({ ask, nonce });
    setView("calendar");
  }

  // A chat citation clicked anywhere opens that archived conversation in the global chat view,
  // scrolled to the cited turn (board card 7E PR3). The cited chat may be any conversation (general
  // or another project's), so it always lands in the global chat, not the current project pane. The
  // turn id is set only after its messages load, so ChatView finds the target turn to flash.
  function openChatCitation(conversationId: number, turnId: number | null) {
    setView("chat");
    void selectConversation(conversationId).then(() => {
      if (turnId == null) return; // a chat cited without a specific turn — just open it
      setFocusTurn((prev) => ({ id: turnId, nonce: (prev?.nonce ?? 0) + 1 }));
    });
  }

  function newConversation() {
    setActiveId(null);
    leaveConversation();
    chat.setMessages([]);
  }

  // The Chats row's New, and the palette's New chat: always a global conversation, on its own tab.
  function startGlobalChat() {
    setView("chat");
    newConversation();
  }

  // Delete a global conversation for good (card 7G). If it's the one on screen, drop back to a blank
  // new chat; then refresh the sidebar list. The sidebar confirms before calling this.
  async function handleDeleteConversation(id: number, memoriesToo: boolean) {
    try {
      await deleteConversation(id, memoriesToo);
    } catch (e) {
      chat.setError(String(e));
      return;
    }
    if (activeIdRef.current === id) newConversation();
    await refreshConversations();
  }

  // Move a global-list conversation into a project (or back to global). Card B.
  //
  // The Chats tab now splits the roster, so a chat moved INTO a project leaves the Global-chats
  // section it was listed in. If that chat is the one on screen, clear to a fresh one rather than
  // leaving the user looking at a conversation with no row anywhere in the sidebar — the same
  // courtesy `useProjectChat.moveConversation` already does when a chat leaves an open project.
  // (Before the split every chat appeared in one flat list, so the row simply re-labelled and a
  // plain refresh was enough.)
  async function handleMoveConversation(id: number, project: string | null) {
    try {
      await setConversationProject(id, project);
    } catch (e) {
      chat.setError(String(e));
      return;
    }
    if (project != null && project !== "" && activeIdRef.current === id) newConversation();
    await refreshConversations();
  }

  // Returns whether the exchange completed, so the type-ahead queue (#152) knows to continue or stop.
  async function handleSend(text: string, web: WebChoice): Promise<boolean> {
    // Power-user parity with "+ New": /new · /done starts a fresh chat instead of sending, so the
    // trigger never reaches the model or the vault (board card 7E). Not a failure — a queue behind it
    // should carry on into the fresh chat, which is what "/new then my question" plainly means.
    if (isNewChatTrigger(text)) {
      newConversation();
      return true;
    }
    let convId = activeId;
    if (convId == null) {
      try {
        const created = await createConversation();
        convId = created.id;
        setActiveId(created.id);
        setConversations((prev) => [created, ...prev]);
      } catch (e) {
        chat.setError(String(e));
        return false;
      }
    }

    return exchange(convId, text, web);
  }

  /** Send `text` in a chat and read it again once it is answered. The send queue sends nothing else
   *  there before that is over (lib/chatAnswering), whoever asked. `web` is the composer's button, so a
   *  question that didn't come from the composer asks for no search. */
  function exchange(convId: number, text: string, web: WebChoice = "off"): Promise<boolean> {
    return whileAnswering(convId, async () => {
      const ok = await chat.send(convId, text, { web });

      // Reload persisted state. The conversation list (titles/order) always
      // refreshes; the messages are adopted only if the user is still here.
      try {
        const [msgs, convs] = await Promise.all([getMessages(convId), listConversations()]);
        setConversations(convs);
        if (activeIdRef.current === convId) {
          chat.setMessages(msgs);
        }
      } catch {
        /* keep optimistic state on reload failure */
      }
      return ok;
    });
  }

  /** The person said what this chat may see (#1442), and its message goes on. */
  async function answerAccess(convId: number, said: AccessAnswer) {
    const again = await chat.answerAccess(convId, said);
    if (again) void exchange(convId, again.text, again.web);
  }

  // Route a question typed in the focus box (board card 9) to a fresh general chat and send it — that
  // chat is grounded in the same structured flags, so "am I ready for tomorrow?" answers from them.
  // Creates the conversation explicitly (not via handleSend) so it can never append to a stale active
  // conversation still in this closure's state.
  async function askInChat(text: string) {
    setView("chat");
    try {
      const created = await createConversation();
      setActiveId(created.id);
      setConversations((prev) => [created, ...prev]);
      leaveConversation();
      chat.setMessages([]);
      // Not through the queue: it would wait there for another chat's answer.
      await exchange(created.id, text);
    } catch (e) {
      chat.setError(String(e));
    }
  }

  // Switch the chat to a larger-context model (the context meter's Upgrade option, card 7D). Promote the
  // chosen model to the first row of the list (the others stay behind it), then re-read settings so the picker
  // and sidebar tag reflect it.
  function handleUpgrade(modelId: string) {
    // The meter's larger-model list is OpenRouter's. A chat on a provider of the person's own has no
    // such list (the backend sends none), and writing one here would change the OpenRouter list for
    // a role that never reads it (`upgradeChatModel` does nothing for it). The first edit of a list
    // leaves out saved models that were not in use; that is said here in the list editor's own line
    // rather than dropped without a word. Return the promise so the context meter can re-read AFTER
    // the switch has landed. The line is information, not a failure, so it is a neutral notice and
    // not the error banner.
    return upgradeChatModel(settings, modelId, switchToLargerChatModel)
      .then((note) => {
        if (note) setListNotice(note);
        return refreshSettings();
      })
      .catch(() => {});
  }

  // A click on the "not working" card. `fromNowOn` first puts the offered row at the head of Chat's
  // list (one list edit: the backend refuses a provider that isn't allowed, and the error shows),
  // and either way the turn goes once to exactly the model the offer named, through the backend's
  // own checks. Never automatic: only a click gets
  // here. The wiring itself lives in `useNotWorkingActions` (one click at a time, tested there).
  const notWorkingActions = useNotWorkingActions({
    card: chat.notWorking,
    // The list keeps an effort it already had for this row; a new row starts at the role's default.
    // The first edit of a list nobody had edited leaves saved models out: said once, as a notice
    // (Q7), the way the list editor and the larger-model switch say it.
    promote: async (entry) => {
      const edited = await promoteEntry("chat", entry.provider, entry.model);
      const line = edited.materialised ? firstEditLine(edited.unused_saved) : null;
      if (line) setListNotice(line);
    },
    resend: chat.resend,
    setError: chat.setError,
    settled: async (convId) => {
      const [msgs, convs] = await Promise.all([getMessages(convId), listConversations()]);
      setConversations(convs);
      if (activeIdRef.current === convId) chat.setMessages(msgs);
    },
    refreshSettings,
    focusComposer: () =>
      document.querySelector<HTMLTextAreaElement>('[data-help="chat-composer"] textarea')?.focus(),
    dropFailedSend: () => {
      if (queue.failedId != null) queue.remove(queue.failedId);
    },
  });

  const chatAsk = chat.askIn(activeId);

  if (loading) {
    // A wireframe of the app shell (sidebar + content) rather than a bare spinner, so
    // the first paint already has PM's shape.
    return (
      <div className="flex h-full bg-bg">
        <div className="flex w-60 shrink-0 flex-col gap-2 border-r border-border p-3">
          <Skeleton className="h-7 w-28" />
          <div className="mt-3 flex flex-col gap-1.5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-7 w-full" />
            ))}
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-3 p-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-5 w-2/3" />
        </div>
      </div>
    );
  }

  // The curtain comes first: another profile is the active writer of this shared vault,
  // so the store is closed here until we take the baton.
  if (vaultLock && !vaultLock.active) {
    return (
      <VaultCurtain
        status={vaultLock}
        reason={curtainReason}
        onChange={() =>
          vaultLockStatus()
            .then(setVaultLock)
            .catch(() => {})
        }
      />
    );
  }

  // The pointed shared vault was DELETED by its owner (a discovery tombstone marks it) — a
  // positive, honest notice + switch-to-local, ahead of the generic "couldn't open" gate
  // below (which would otherwise show the unreachable-folder story for a folder that's gone
  // for good). Only set when the folder is genuinely absent, so a live vault never hits this.
  // Not while a change of this account's to that vault is unfinished: the switch is refused then, and
  // the gate below has the way out.
  if (vault?.deleted_notice && !(vault.fault && vault.change_unfinished)) {
    return <DeletedVaultNotice notice={vault.deleted_notice} onAcknowledged={completeUnlock} />;
  }

  // A boot-time open failure (an AV / search-indexer file lock, a denied or gone pointed
  // root, disk I/O) degrades to this recovery gate instead of aborting the app (B1-6). It
  // sits before the unlock prompt: a vault that failed to OPEN has no passphrase to enter —
  // it needs Retry, Repair access, or a step back to a vault on this account.
  if (vault?.fault) {
    return <VaultOpenError status={vault} onResolved={completeUnlock} />;
  }

  // The vault unlock gate comes next — it gates real decryption (the store is closed),
  // so it sits ahead of the soft biometric lock and the rest of the app.
  if (vaultNeedsUnlock) {
    return <VaultUnlock status={vault} onUnlocked={completeUnlock} />;
  }

  // The launch lock sits in front of everything (but below the title bar, which lives in
  // main.tsx) so the window stays draggable/closable while locked.
  if (locked) {
    return <LockScreen onUnlocked={() => setLocked(false)} />;
  }

  // The join offer (issue #337): a fresh profile (no key yet, still on its own device
  // vault) is offered any shared vault another account advertised on this PC, before
  // onboarding. Joining swaps the whole store, so it reloads the webview — the same
  // pattern as the backup-restore switch; the just-joined flag lets onboarding and the
  // Connectors tab explain what's theirs alone. Skipping falls through to onboarding
  // for this launch; the offer returns next launch.
  // Not once setup has written this vault: it is in use then.
  const begun = firstStatus?.setup_left?.vault_written === true;
  if (!aiReady && !begun && !joinSkipped && vault?.mode === "device" && sharedOffers.length > 0) {
    return (
      <VaultJoin
        vaults={sharedOffers}
        onJoined={() => {
          markJustJoinedVault();
          window.location.reload();
        }}
        onSkip={() => setJoinSkipped(true)}
      />
    );
  }

  if (!aiReady) {
    return (
      <div className="flex h-full flex-col">
        {/* Here as well: a new vault after "Start fresh" begins with this page. */}
        <FreshStartStrip vault={vault?.fresh_start ?? null} />
        <div className="min-h-0 flex-1">
          {/* Help mode is one of the settings setup can go through. */}
          <HelpContext.Provider value={{ enabled: helpMode, setEnabled: updateHelpMode }}>
            {" "}
            <SetupFlow
              from={firstStatus}
              onDone={() => {
                setAiReady(true);
                void refreshConversations(true);
              }}
            />
          </HelpContext.Provider>
        </div>
      </div>
    );
  }

  return (
    <HelpContext.Provider value={{ enabled: helpMode, setEnabled: updateHelpMode }}>
      {/* The document reader mounts once here so any surface — Documents, a project's file list, a
          chat citation — can open it via useReader(). Closes itself when the top-level view changes. */}
      {/* The daily briefing is loaded once here rather than per-surface: the Focus card, the
          sidebar panel and the floating panel can all be mounted at once, and the backend's
          regenerate command has no single-flight guard of its own. */}
      <BriefingProvider>
        <ReaderProvider
          view={view}
          onOpenProject={openProject}
          onOpenPinboard={
            isReachable(PINBOARD_VIEW, navEntries, nav, modsLoaded)
              ? () => setView(PINBOARD_VIEW)
              : undefined
          }
        >
          <div className="pm-app flex h-full flex-col text-ink">
            <UpdateBanner update={update} />
            {metaWarning && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 border-b border-border bg-accent-soft px-4 py-2 text-sm text-ink2"
              >
                <span>{metaWarning}</span>
                <button
                  className="shrink-0 font-medium text-ink3 underline underline-offset-2 hover:text-ink"
                  onClick={() => setMetaWarning(null)}
                >
                  {say("Dismiss")}
                </button>
              </div>
            )}
            <FreshStartStrip vault={vault?.fresh_start ?? null} />
            {/* A change to the vault that stopped half-way. Settings, where it was started, draws its
                own copy while open. */}
            {!showSettings && <VaultChangeFailedStrip />}
            {vaultFaultNotice && (
              <Callout variant="strip" size="md" className="flex items-start justify-between gap-3">
                <span>
                  {say("{vaultFaultNotice} You can fix this from Settings → Data & Security.", {
                    vaultFaultNotice,
                  })}
                </span>
                <button
                  className="shrink-0 font-medium underline underline-offset-2"
                  onClick={() => setVaultFaultNotice(null)}
                >
                  {say("Dismiss")}
                </button>
              </Callout>
            )}
            {/* The one-time On battery question (#432). App-wide, because the moment it matters is
                whatever tab is open when the battery runs low; renders nothing until it is asked. */}
            <PowerConsentStrip status={localAi} />
            <PowerMoveCard status={localAi} />
            {/* Whether PM may record what the person does in it, asked once. Settings has it as a switch. */}
            <RecordAsk hidden={showSettings || runningSetup} />
            {/* An automatic backup that didn't reach a ticked destination. Settings' Backup tab shows
                where each one stands itself. */}
            {!showSettings && <BackupMissedStrip onOpenBackup={() => openSettings("backup")} />}
            {/* An export or a backup to a file, begun in Settings, that goes on and then ends while the
                person is somewhere else. Settings has a copy of its own. */}
            {!showSettings && <FileRunStrip />}
            {/* A browser sign-in in progress, with its link for another browser. Settings shows it
                itself while open, as its scrim covers this; renders nothing otherwise. */}
            {!showSettings && !runningSetup && <SignInStrip />}
            {/* The safety list's notices (a mod paused or removed), on every tab but the Mods tab,
                which draws them itself. Settings draws its own copy while it is open, as its scrim
                covers this one. */}
            {!showSettings && <ModsAppStrips view={view} onOpenMods={() => setView("mods")} />}
            {/* What a mod said through `notify` (text and a Dismiss, on every tab), and the key
                field a mod's `secrets.set` asked for. Both wait while Settings is open: its scrim
                covers the strips (it draws its own copy), and a second dialog would fight it for
                focus. */}
            {!showSettings && <ModNoticeStrips />}
            {/* What PM says about the Pinboard's move into its mod: both boards kept, a copy with
                characters replaced, a board a restore put back, a board that can't move yet.
                Draws nothing unless a move or restore left a note; Settings draws its own copy
                while open. */}
            {!showSettings && <PinboardMoveStrips />}
            {!showSettings && <ModKeyAsks />}
            <div
              className={`relative flex flex-1 overflow-hidden ${leftBar.resizing ? "select-none" : ""}`}
            >
              {leftBar.collapsed && <CollapseTab side="left" onExpand={leftBar.expand} />}
              {!leftBar.collapsed && (
                <Sidebar
                  width={leftBar.width}
                  onStartResize={leftBar.startResize}
                  resizing={leftBar.resizing}
                  view={view}
                  onNavigate={setView}
                  onOpenProject={openProject}
                  conversations={inProject ? projectChat.conversations : conversations}
                  activeId={inProject ? projectChat.convId : activeId}
                  reviewCount={reviewCount}
                  peopleCount={peopleBadgeCount(
                    owedMeetings.meetings.length,
                    contactsAttention.changes,
                    toReach.length,
                  )}
                  betterFit={betterFit}
                  sheetsNudge={sheetsNudge}
                  contactsNudge={contactsAttention.signedOut.length > 0}
                  onSelect={
                    inProject
                      ? projectChat.openConversation
                      : (id) => {
                          setView("chat");
                          void selectConversation(id);
                        }
                  }
                  onRename={
                    // Global chats only: a project chat has no title control anywhere.
                    inProject
                      ? undefined
                      : (id) => {
                          setView("chat");
                          void selectConversation(id);
                          setRenameId(id);
                        }
                  }
                  onDelete={inProject ? projectChat.deleteConversation : handleDeleteConversation}
                  onMove={inProject ? projectChat.moveConversation : handleMoveConversation}
                  // Two handlers, because the sidebar now has two New buttons that make two
                  // different things. `onNew` (the Chats row) is ALWAYS a global conversation and
                  // navigates there, even with a project open — it used to switch to
                  // `projectChat.newChat` whenever one was, so the same button quietly made a
                  // project chat with nothing on screen to say so. `onNewProjectChat` sits over the
                  // project's own conversation list, where the scope is not in question.
                  onNew={startGlobalChat}
                  onNewProjectChat={projectChat.newChat}
                  onOpenSettings={() => openSettings()}
                  onOpenModels={() => openSettings("ai")}
                  onOpenWhatsNew={() => setShowWhatsNew(true)}
                  onOpenPalette={() => setShowPalette(true)}
                  chatModel={footerRow(settings, "chat").id}
                  backgroundModel={footerRow(settings, "background").id}
                  chatFallbacks={footerRow(settings, "chat").fallbacks}
                  backgroundFallbacks={footerRow(settings, "background").fallbacks}
                  chatVia={footerRow(settings, "chat").via}
                  backgroundVia={footerRow(settings, "background").via}
                  chatViaTitle={footerRow(settings, "chat").viaTitle}
                  chatViaDue={footerRow(settings, "chat").viaDue}
                  backgroundViaTitle={footerRow(settings, "background").viaTitle}
                  backgroundViaDue={footerRow(settings, "background").viaDue}
                  localAi={localAi}
                />
              )}

              {/* One boundary around the views, so a render throw in any of them costs that view
                  and not the window: TitleBar (main.tsx), the sidebar and the collapse tab all sit
                  OUTSIDE it, so "go back" always works — which is why the card offers no back
                  button of its own. The `key` IS the reset: clicking any sidebar entry changes
                  `view`, React discards the errored instance and mounts a clean one, so no
                  `onReset` plumbing is needed. `selectedProject` is in the key too, or a project
                  that crashes ProjectView would poison the next project opened (`view` alone stays
                  "project").

                  A mod's tab (`mod:<id>`) is NOT drawn here: ModTabHost (below) draws it, through ModTab,
                  which puts the mod's frame in it when the mod can run (behind the Mods notice until
                  it is accepted on this computer) and PM's own panel when it can't. It sits outside
                  this keyed boundary so a tab just left can stay mounted,
                  hidden, while its frame saves (`lifecycle.suspend`). A `mod:` view draws nothing
                  here, and must never fall through to the last branch, which is the chat's. */}
              <ErrorBoundary key={`${view}:${selectedProject ?? ""}`} what={say("This view")}>
                {view === "focus" ? (
                  <main className="flex h-full flex-1 flex-col">
                    <FocusView
                      onOpenProject={openProject}
                      onAsk={askInChat}
                      onCalendar={toCalendar}
                      onMail={(text) => {
                        setMailAsk(text);
                        setView("mail");
                      }}
                      onOpenDocuments={() => setView("documents")}
                      onOpenMod={setView}
                      onOpenMoods={() => setView("moods")}
                      onConnectCalendar={() => openSettings("connectors")}
                      onOpenTimeZoneSettings={() => openSettings("general", "sec-general-timezone")}
                      owed={owedMeetings.meetings}
                      zone={userZone}
                      onMeetingAnswered={owedMeetings.reload}
                      onOpenPerson={openPerson}
                    />
                  </main>
                ) : view === "project" && selectedProject ? (
                  <main className="flex h-full flex-1 flex-col">
                    <ProjectView
                      project={selectedProject}
                      chat={projectChat}
                      localAi={localAi}
                      focusDocId={selectedDocId}
                      onOpenChatCitation={openChatCitation}
                      onUpgrade={handleUpgrade}
                      onBack={() => setView("focus")}
                      onOpenPerson={openPerson}
                      onOpenDocuments={() => setView("documents")}
                    />
                  </main>
                ) : view === "calendar" ? (
                  <main className="flex h-full flex-1 flex-col">
                    <h1 className="sr-only">{say("Calendar")}</h1>
                    <CalendarView
                      onOpenProject={openProject}
                      onOpenMod={setView}
                      addToMod={addToMod.offer}
                      onPopOut={() => void openCalendarWindow().catch(() => {})}
                      reveal={calendarReveal}
                      onRevealTaken={() => setCalendarReveal(null)}
                      add={eventAdd}
                      onAddTaken={() => setEventAdd(null)}
                      asked={eventAsked}
                      onAskedTaken={() => setEventAsked(null)}
                      onOpenPerson={openPerson}
                      changesPeople
                      onOpenTimeZoneSettings={() => openSettings("general", "sec-general-timezone")}
                    />
                  </main>
                ) : view === "meetings" ? (
                  <main className="flex h-full min-w-0 flex-1 flex-col">
                    <MeetingsView
                      // The one it goes to now, as the sidebar says it.
                      backgroundModel={
                        localAi?.background_local_model ?? footerRow(settings, "background").id
                      }
                      onOpenVoice={() => openSettings("voice")}
                    />
                  </main>
                ) : view === "moods" ? (
                  <main className="flex h-full min-w-0 flex-1 flex-col">
                    <MoodsView />
                  </main>
                ) : view === "mail" ? (
                  <main className="flex h-full min-w-0 flex-1 flex-col">
                    <MailView
                      ask={mailAsk}
                      onAsked={() => setMailAsk(null)}
                      show={mailShown}
                      onShown={() => setMailShown(null)}
                      onLinkAccount={(provider) => {
                        // Unfold its group first, or the link lands on a group folded to nothing.
                        const [group, anchor] = {
                          gmail: ["Google", CONNECTOR_ANCHORS.googleMail],
                          icloud: [
                            "Apple",
                            readConnectorGrouping() === "kind"
                              ? CONNECTOR_ANCHORS.appleMail
                              : CONNECTOR_ANCHORS.appleContacts,
                          ],
                          outlook: ["Microsoft", CONNECTOR_ANCHORS.microsoftMail],
                          server: [say("Other email"), CONNECTOR_ANCHORS.otherMail],
                        }[provider];
                        writeFold(connectorFoldKey(group), true);
                        openSettings("connectors", anchor);
                      }}
                    />
                  </main>
                ) : view === "people" ? (
                  // Before the final Chat branch: a view with no branch here draws Chats.
                  <main className="flex h-full min-w-0 flex-1 flex-col">
                    <PeopleView
                      reveal={peopleReveal}
                      onRevealTaken={() => setPeopleReveal(null)}
                      add={personAdd}
                      onAddTaken={() => setPersonAdd(null)}
                      onOpenProject={openProject}
                      onOpenMail={openMailIn}
                      onShowPlace={showPlace.show}
                      owed={owedMeetings.meetings}
                      onReviewMeetings={setMeetingDialog}
                      toReach={toReach}
                      onOpenContactsSettings={(anchor) => {
                        // Unfold the provider's group first, or the link lands on a group folded to
                        // nothing. Settings mounts on open, so the group reads the fold then.
                        const group =
                          anchor === CONNECTOR_ANCHORS.appleContacts
                            ? "Apple"
                            : anchor === CONNECTOR_ANCHORS.outlookContacts ||
                                anchor === CONNECTOR_ANCHORS.microsoft
                              ? "Microsoft"
                              : "Google";
                        writeFold(connectorFoldKey(group), true);
                        openSettings("connectors", anchor);
                      }}
                      zone={userZone}
                    />
                  </main>
                ) : view === "documents" ? (
                  <main className="flex h-full flex-1 flex-col">
                    <DocumentEditorPage>
                      <DocumentsView
                        reviewCount={reviewCount}
                        showReview={reviewAsk}
                        onReviewed={refreshReviewCount}
                        onOpenSettings={() => openSettings("ai")}
                      />
                    </DocumentEditorPage>
                  </main>
                ) : view === "teach" ? (
                  <main className="flex h-full flex-1 flex-col">
                    <TeachView
                      onOpenDocuments={() => setView("documents")}
                      onOpenChat={openChatCitation}
                    />
                  </main>
                ) : view === "dev" ? (
                  <main className="flex h-full flex-1 flex-col">
                    <DevView />
                  </main>
                ) : isModView(view) ? null : isModsRoute(view) ? (
                  // The Mods tab.
                  <main className="flex h-full min-w-0 flex-1 flex-col">
                    <ModsRoute
                      view={view}
                      localAi={localAi}
                      onOpenMods={() => setView("mods")}
                      onOpenSettings={(tab) => openSettings(tab)}
                    />
                  </main>
                ) : (
                  <main className="flex h-full flex-1 flex-col">
                    {chat.error && (
                      <Callout variant="strip" size="md" className="font-ui">
                        {chat.error}
                      </Callout>
                    )}
                    {listNotice && (
                      <ListNotice text={listNotice} onDismiss={() => setListNotice(null)} />
                    )}
                    {chat.fallback && (
                      <FallbackStrip fallback={chat.fallback} onDismiss={chat.dismissFallback} />
                    )}
                    {activeConv && (
                      <div className="flex items-center border-b border-rule px-4 py-2">
                        <ConversationTitle
                          conversationId={activeConv.id}
                          title={activeConv.title}
                          startEditing={renameId === activeConv.id}
                          onEditStarted={() => setRenameId(null)}
                          onRenamed={(title) =>
                            setConversations((prev) =>
                              prev.map((c) => (c.id === activeConv.id ? { ...c, title } : c)),
                            )
                          }
                        />
                      </div>
                    )}
                    <h1 className="sr-only">{say("Chats")}</h1>
                    <ChatView
                      messages={chat.messages}
                      conversationId={activeId}
                      prompts={chat.prompts}
                      confidences={chat.confidences}
                      providers={chat.providers}
                      webNotes={chat.webNotes}
                      lookedIn={chat.lookedIn}
                      showProvenance={!!localAi?.configured}
                      streaming={chat.streaming}
                      unsavedReply={chat.unsavedIn(activeId)}
                      streamingThought={chat.streamingThought}
                      thoughts={chat.thoughts}
                      onLiveFold={chat.noteLiveFold}
                      onThoughtFold={chat.noteThoughtFold}
                      thoughtFold={chat.thoughtFold}
                      onOpenChatCitation={openChatCitation}
                      focusTurn={focusTurn}
                    />
                    {activeId != null && chatAsk && (
                      <ChatAccessCard
                        key={activeId}
                        ask={chatAsk}
                        onAnswer={(said) => answerAccess(activeId, said)}
                      />
                    )}
                    {chat.notWorking && (
                      <NotWorkingCard
                        info={chat.notWorking.info}
                        busy={chat.sending || notWorkingActions.busy}
                        focusOnMount={notWorkingActions.afterClick}
                        onUse={(offer) => void notWorkingActions.use(offer, false)}
                        onUseFromNowOn={(offer) => void notWorkingActions.use(offer, true)}
                        onEditList={() => openSettings("ai", "sec-ai-route-chat")}
                        onRaiseLimit={() =>
                          openSettings("ai", raiseLimitSection(chat.notWorking?.info.limit))
                        }
                      />
                    )}
                    <QueuedMessages
                      queued={queue.queued}
                      stalled={queue.stalled}
                      failedId={queue.failedId}
                      onRemove={queue.remove}
                      onEdit={queue.edit}
                      onHold={queue.hold}
                      onResume={queue.resume}
                    />
                    <Composer
                      // Deliberately NOT `chat.sending`: typing ahead is the feature. The composer
                      // only refuses when the queue is full, which is the one case where accepting
                      // would silently drop what was typed. `sending` drives the WORDING instead —
                      // what Enter does changes mid-answer, so the box has to say which it is.
                      disabled={queue.full}
                      busy={chat.sending}
                      stalled={queue.stalled}
                      onSend={(text, web) => queue.enqueue(text, web)}
                      leftTools={
                        <>
                          <ContextMeter
                            conversationId={activeId}
                            refreshKey={chat.messages.length}
                            onUpgrade={handleUpgrade}
                          />
                          <ChatAccessButton
                            conversationId={activeId}
                            refreshKey={`${chat.messages.length} ${chatAsk != null}`}
                          />
                          <ProviderChip status={localAi} />
                          <DirectRouteChip
                            settings={settings}
                            localAi={localAi}
                            busy={chat.sending}
                          />
                          <ThinkingToggle status={localAi} />
                        </>
                      }
                      rightTools={
                        <RetrievalExplainPanel
                          messages={chat.messages}
                          conversationId={activeId ?? undefined}
                        />
                      }
                    />
                  </main>
                )}
              </ErrorBoundary>

              {/* The mods' own tabs: the one on screen, and one just left while its frame flushes.
                  The page hooks beside the reader: PM's own task editor for `ui.openTaskEditor` (one
                  at a time), the "Map data" window, and the ways to somebody in People and to the
                  document engine's setup. Main window only, as every
                  frame is; the pop-out Calendar keeps the editor CalendarView mounts. */}
              <ModPageHooksHost
                onOpenEngineSetup={() => setView("documents")}
                onOpenPerson={openPerson}
              >
                <ModTabHost
                  view={view}
                  onOpenMods={() => setView("mods")}
                  onOpenSettings={(tab) => openSettings(tab)}
                  held={showPlace.held ?? addToMod.held}
                  onHeldTaken={showPlace.held ? showPlace.taken : addToMod.taken}
                />
              </ModPageHooksHost>

              {showSettings && (
                // No scrim wrapper: SettingsView is a Modal now and brings its own (kept below the
                // title bar, like WhatsNew below). The one that used to be here double-darkened the
                // moment it did — the exact trap the WhatsNew comment warns about.
                //
                // The provider sits ABOVE SettingsView, not inside it: the controls that defer
                // their write are several levels down (a tab's own component) while the thing that
                // acts on them — the footer's Save and the leave guard — is SettingsView itself, so
                // both sides need a context neither of them owns.
                <SettingsPendingProvider>
                  <SettingsView
                    onRunSetup={() => {
                      setShowSettings(false);
                      setRunningSetup(true);
                    }}
                    initialTab={settingsTab}
                    initialSection={settingsSection}
                    onClose={() => {
                      setShowSettings(false);
                      refreshSettings();
                    }}
                    onOpenDev={() => {
                      setShowSettings(false);
                      setView("dev");
                    }}
                    onOpenTeach={() => {
                      setShowSettings(false);
                      setView("teach");
                    }}
                    onCalendar={(ask) => {
                      setShowSettings(false);
                      refreshSettings();
                      toCalendar(ask);
                    }}
                    betterFit={betterFit}
                    sheetsNudge={sheetsNudge}
                    contactsNudge={contactsAttention.signedOut.length > 0}
                    onBetterFitChange={() => void refreshBetterFit()}
                  />
                </SettingsPendingProvider>
              )}

              {/* "Run setup again", from Settings. Over the app like Settings, not in place of it, so a
                  chat being answered, a draft or an open mod is still there afterwards. */}
              {runningSetup && (
                <Modal
                  open
                  onClose={closeSetupAgain}
                  widthClassName="max-w-none"
                  heightClassName="max-h-none"
                  overflowClassName="overflow-hidden"
                  className="pm-settings pm-shell"
                  style={{ position: "fixed", top: "2.25rem", right: 0, bottom: 0, left: 0 }}
                  label={say("Run setup again")}
                >
                  <SetupFlow again onDone={closeSetupAgain} />
                </Modal>
              )}

              {/* WhatsNew renders its own Modal (scrim + centering, kept below the title bar), so it
                needs no extra wrapper scrim here — that only double-darkened the content. */}
              {showWhatsNew && <WhatsNew onClose={closeWhatsNew} currentVersion={appVersion} />}

              {meetingDialog && (
                <MeetingDialog
                  meetings={meetingDialog}
                  onClose={() => setMeetingDialog(null)}
                  onAnswered={owedMeetings.reload}
                  onOpenPerson={(uid) => {
                    setMeetingDialog(null);
                    openPerson(uid);
                  }}
                />
              )}

              {showPalette && (
                <CommandPalette
                  onClose={() => setShowPalette(false)}
                  onOpenProject={openProject}
                  onOpenConversation={openChat}
                  onOpenEvent={revealEvent}
                  onOpenPerson={openPerson}
                  onNavigate={setView}
                  onOpenSettings={() => openSettings()}
                  onOpenAppleAccounts={() => {
                    writeFold(connectorFoldKey("Apple"), true);
                    openSettings("connectors", CONNECTOR_ANCHORS.appleContacts);
                  }}
                  onOpenAnywhereSettings={() => openSettings("general", "sec-general-open")}
                  onOpenAssistant={() => openSettings("assistant")}
                  onOpenReview={openReview}
                  onNewDocument={() => void newDocument(inProject ? selectedProject : "")}
                  actions={{
                    addTask: setNewTask,
                    addEvent: (title) => {
                      setEventAdd({ title, nonce: Date.now() });
                      setView("calendar");
                    },
                    addPerson: (name) => {
                      setPersonAdd({ name, nonce: Date.now() });
                      setView("people");
                    },
                    newChat: startGlobalChat,
                    openBackup: () => openSettings("backup"),
                    showWhatsNew: () => setShowWhatsNew(true),
                    lock: () => void lockApp().catch(() => {}),
                  }}
                />
              )}

              {/* The editor every task surface opens, for the palette's Add a task: planned for
                  today, as Focus's + New task is. */}
              <TaskEditor
                open={newTask !== null}
                task={null}
                defaults={
                  newTask === null ? undefined : { ...newTaskDefaults(new Date()), title: newTask }
                }
                onClose={() => setNewTask(null)}
              />
            </div>
            {/* The floating briefing, mounted beside the help overlay so it outlives every tab switch and

                sits after all the vault / lock / onboarding early returns above. Renders nothing unless the

                user has switched it on. */}

            <BriefingPanel />

            {/* The document editor's window, over the reader and any tab (#1135). What is typed in it
                lives outside React, so the curtain above doesn't lose it. */}
            <DocumentEditorHost
              view={view}
              onView={(tab: View) => {
                setShowSettings(false);
                setView(tab);
              }}
            />
            {handedPage && (
              <HandedPageDialog page={handedPage} onClose={() => setHandedPage(null)} />
            )}
            <LeftSaving />

            <OpenTargets
              asked={askedTarget}
              onOpenProject={openProject}
              onOpenEvent={revealEvent}
              onOpenChat={openChat}
              onOpenPerson={openPerson}
              onOpenMail={openMailIn}
              onOpenMod={setView}
              onLeaveSettings={() => {
                if (!showSettings) return;
                setShowSettings(false);
                refreshSettings();
              }}
              onOpenPlace={(place) => {
                if (place.kind === "settings") return openSettings(place.tab, place.section);
                setShowSettings(false);
                setView(place.view);
              }}
            />

            <HelpOverlay />
          </div>
        </ReaderProvider>
      </BriefingProvider>
    </HelpContext.Provider>
  );
}
