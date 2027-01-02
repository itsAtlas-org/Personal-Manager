// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { CalendarOverview, Conversation, LocalLlmStatus } from "../lib/types";
import {
  calendarOverview,
  listArchivedProjects,
  listProjects,
  memoriesFromChat,
  onCalendarSynced,
} from "../lib/ipc";
import { archivedSet, isArchived } from "../lib/archivedProjects";
import { shortModel } from "../lib/format";
import { isThisComputerName } from "../lib/directProviders";
import { inOllamaCloud, OLLAMA_CLOUD } from "../lib/ollamaCloud";
import {
  readHidden,
  readRosterOpen,
  rosterCount,
  writeHidden,
  writeRosterOpen,
  withShown,
} from "../lib/calendarPrefs";
import { localEndpointState, LOCAL_STATE_LABEL, LOCAL_STATE_TOKEN } from "../lib/localStatus";
import {
  ACTIVITY_DETAIL,
  ACTIVITY_LABEL,
  awaitsLocalModel,
  localModelActivity,
  type LocalModelActivity,
} from "../lib/localModelState";
import {
  keptLocalTitle,
  onBatteryRowTitle,
  powerDetail,
  powerOf,
  powerTag,
  type PowerTag,
} from "../lib/powerRoute";
import type { View } from "../lib/nav";
import {
  useDepth,
  useTheme,
  milestoneColor,
  pinboardColor,
  sourceColors,
  sourceShapeIndex,
  birthdayColor,
  taskColor,
  modColors,
} from "../theme";
import {
  BIRTHDAY_CALENDAR_ID,
  MILESTONE_CALENDAR_ID,
  PINBOARD_CALENDAR_ID,
  TASK_CALENDAR_ID,
} from "../lib/calendar-layout";
import { otherMods, useCalendarOverlays } from "../lib/calendarOverlays";
import { CalendarSourceList } from "./calendar/CalendarSourceList";
import { CalendarDialog } from "./calendar/edit/CalendarDialog";
import type { Managed } from "../lib/calendarEdit/manage";
import { Button, cn, Collapsible, ConfirmDialog, Dialog, NavItem, Select } from "./ui";
import { chatsFromFocus, globalChats, projectChats } from "../lib/chatNav";
import { APP_SUGGESTED, useAppSuggested } from "../lib/appSuggestions";
import { AttentionDot } from "./AttentionDot";
import { Briefing } from "./Briefing";
import { readBriefingInSidebar, subscribeBriefingPrefs } from "../lib/briefingPrefs";
import { readChatSectionOpen, writeChatSectionOpen, type ChatSectionId } from "../lib/chatPrefs";
import { SidebarNav } from "./SidebarNav";
import { openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { conversationMenuItems } from "../lib/conversationMenu";
import { projectMenuItems } from "../lib/projectMenu";
import { PANE_LAYER } from "../lib/streamWindow";
import { useArchiveProject } from "../lib/archiveProject";
import { say, sayCount } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

/** The command-palette shortcut hint shown in the sidebar (⌘ on macOS). */
const SHORTCUT_HINT =
  typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? "⌘K" : say("Ctrl K");

/** One foldable section of the Chats tab's sidebar, with a count and its own empty state. The
 *  heading keeps the mono/uppercase/ink4 treatment the single "Conversations" label had, so the
 *  two sections read as the same furniture rather than a new kind of thing.
 *
 *  The fold is remembered per device (lib/chatPrefs). It has to be: this whole block is gated on
 *  `view === "chat"`, so the section unmounts on every tab switch — before, that reseeded from
 *  `defaultOpen` and the user's choice was lost on navigation as well as on restart. Reading in a
 *  lazy initialiser therefore also repairs the tab-switch case for free, and the
 *  `pm:settings-changed` subscription covers the case the initialiser can't: Settings renders as an
 *  overlay over a STILL-MOUNTED Sidebar, so a reset from there has to reach us live. */
function ChatSection({
  id,
  title,
  count,
  empty,
  defaultOpen,
  children,
}: {
  id: ChatSectionId;
  title: string;
  count: number;
  empty: string;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readChatSectionOpen(id) ?? defaultOpen);
  useEffect(() => {
    const sync = () => setOpen(readChatSectionOpen(id) ?? defaultOpen);
    window.addEventListener("pm:settings-changed", sync);
    return () => window.removeEventListener("pm:settings-changed", sync);
  }, [id, defaultOpen]);
  return (
    <Collapsible
      className="pt-2"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        writeChatSectionOpen(id, next);
      }}
      meta={count > 0 ? count : undefined}
      title={<span className="text-xs font-semibold text-ink3">{title}</span>}
    >
      {count === 0 ? <p className="px-2 py-2 text-xs text-ink3">{empty}</p> : children}
    </Collapsible>
  );
}

/** The two marks on a conversation row, drawn in the text's own colour so every look and scheme
 *  dresses them (emoji kept their own colours whatever the theme said). */
function FolderGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1.5 4a1 1 0 0 1 1-1h3.6l1.5 1.8h6a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
    </svg>
  );
}

function TrashGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 4.5h11M6 4.5V2.8h4v1.7M4 4.5l.6 9h6.8l.6-9M6.5 7v4M9.5 7v4" />
    </svg>
  );
}

/** One conversation row: the title, plus hover-revealed move/delete controls.
 *
 *  The controls sit OUTSIDE the NavItem (itself a <button>) — a button can't nest a button. They're
 *  hover-revealed siblings overlaid on the row's right edge; `pr-14` on the NavItem keeps a long
 *  title from sliding under them. */
function ConversationRow({
  conversation: c,
  active,
  onSelect,
  onMove,
  onDelete,
  onRename,
}: {
  conversation: Conversation;
  active: boolean;
  onSelect: (id: number) => void;
  onMove: (c: Conversation) => void;
  onDelete: (c: Conversation) => void;
  /** Only the global list passes it: a project chat has no title control to rename it with. */
  onRename?: (c: Conversation) => void;
}) {
  // One menu for the row, from a right-click on it or the Menu key / Shift+F10 on its button (which
  // is focusable, and so are the two hover buttons, whose key bubbles here too).
  const onMenu = (e: ReactMouseEvent) => {
    if (!wantsAppMenu(e)) return;
    openContextMenu(
      e,
      say("Conversation {title}", { title: c.title }),
      conversationMenuItems({
        open: () => onSelect(c.id),
        rename: onRename ? () => onRename(c) : undefined,
        askMove: () => onMove(c),
        askDelete: () => onDelete(c),
      }),
    );
  };
  return (
    <div className="group relative" onContextMenu={onMenu}>
      <NavItem active={active} onClick={() => onSelect(c.id)} className="mb-1 pr-14">
        <span title={c.title}>{c.title}</span>
      </NavItem>
      <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
        <button
          type="button"
          onClick={() => onMove(c)}
          data-help="sidebar-chat-move"
          title={say("Move to a project")}
          aria-label={say("Move conversation “{title}” to a project", { title: c.title })}
          className="inline-flex min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] items-center justify-center rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-ink3 opacity-0 transition hover:bg-surface hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
        >
          <FolderGlyph />
        </button>
        <button
          type="button"
          onClick={() => onDelete(c)}
          data-help="sidebar-chat-delete"
          title={say("Delete chat")}
          aria-label={say("Delete conversation “{title}”", { title: c.title })}
          className="inline-flex min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] items-center justify-center rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-ink3 opacity-0 transition hover:bg-surface hover:text-st-due focus-visible:opacity-100 group-hover:opacity-100"
        >
          <TrashGlyph />
        </button>
      </div>
    </div>
  );
}

interface Props {
  view: View;
  onNavigate: (view: View) => void;
  conversations: Conversation[];
  activeId: number | null;
  reviewCount: number;
  /** Meetings waiting for a "who did you meet?" answer (the badge on the People row). */
  peopleCount?: number;
  onSelect: (id: number) => void;
  /** Delete a conversation for good (card 7G) — the parent owns the mutation + list refresh. */
  /** `memoriesToo`: what PM remembers from that chat goes with it. */
  onDelete: (id: number, memoriesToo: boolean) => void;
  /** Move a conversation into a project, or back to global with `null` (card B). The parent owns the
   *  mutation + list refresh (and, in a project pane, resetting if the open chat leaves the project). */
  onMove: (id: number, project: string | null) => void;
  /** Open a GLOBAL conversation with its header title in edit mode (the row menu's Rename). The
   *  parent owns it: the title control lives in the chat header, not here. */
  onRename?: (id: number) => void;
  /** Start a new GLOBAL conversation — always, from any tab. Deliberately not context-sensitive:
   *  this hangs off the Chats row, and a button there can only honestly mean "a new chat in Chats".
   *  Making it quietly project-scoped whenever a project happened to be open is what made its
   *  predecessor unreadable — you could not tell from looking at it what it would make. */
  onNew: () => void;
  /** Start a new conversation IN THE OPEN PROJECT. Separate from `onNew` because they make
   *  different things, and each sits above the list it adds to. */
  onNewProjectChat: () => void;
  /** Open a project's scoped view from the Chats tab's Projects section. App owns the navigation
   *  (the same `openProject` the Focus cards and the command palette use). */
  onOpenProject: (project: string) => void;
  onOpenSettings: () => void;
  /** The models named in the footer: Settings, on the page that chooses them. */
  onOpenModels: () => void;
  onOpenWhatsNew: () => void;
  onOpenPalette: () => void;
  /** A better-fitting local model is available (#437) — marks the Settings row with a quiet dot. */
  betterFit: boolean;
  /** A connected Google account predates the Sheets permission — same quiet dot, same row. */
  sheetsNudge: boolean;
  /** A contacts account (Google's or Apple's) signed PM out: the same quiet dot, same row. */
  contactsNudge?: boolean;
  /** Active (primary) models, shown in the footer tag; null → using the default. */
  chatModel: string | null;
  backgroundModel: string | null;
  /** How many auto-switch fallbacks are configured behind each primary (0 = none). */
  chatFallbacks: number;
  backgroundFallbacks: number;
  /** A role answered straight by a provider the person reaches with their own key ("OpenAI
   *  direct"), or null on OpenRouter. Said beside the model so the footer never names a model
   *  without the route it takes. */
  chatVia?: string | null;
  backgroundVia?: string | null;
  /** What a route with terms of its own (a Gemini key, free or paid) says on hover, and whether it
   *  is one to look at (free, or paused), which wears the due tint. */
  chatViaTitle?: string | null;
  chatViaDue?: boolean;
  backgroundViaTitle?: string | null;
  backgroundViaDue?: boolean;
  /** Live local-endpoint status (#297). Adds a coloured "Local" line to the model footer — but ONLY
   *  when an endpoint is configured; `null`/unconfigured renders nothing (zero-pixel for cloud-only). */
  localAi: LocalLlmStatus | null;
  /** Live width (px) from the resize hook, and its drag handle + feedback (owned by App so the
   *  collapsed reopen tab can render in the sidebar's place). */
  width: number;
  onStartResize: (e: React.PointerEvent) => void;
  resizing: boolean;
}

export function Sidebar({
  view,
  onNavigate,
  conversations,
  activeId,
  reviewCount,
  peopleCount,
  onSelect,
  onDelete,
  onMove,
  onRename,
  onNew,
  onNewProjectChat,
  onOpenProject,
  onOpenSettings,
  onOpenModels,
  onOpenWhatsNew,
  onOpenPalette,
  betterFit,
  sheetsNudge,
  contactsNudge = false,
  chatModel,
  backgroundModel,
  chatFallbacks,
  backgroundFallbacks,
  chatVia = null,
  backgroundVia = null,
  chatViaTitle = null,
  chatViaDue = false,
  backgroundViaTitle = null,
  backgroundViaDue = false,
  localAi,
  width,
  onStartResize,
  resizing,
}: Props) {
  const { minimal } = useDepth();
  const tabsMenu = useRef<((e: ReactMouseEvent) => void) | null>(null);
  // Which tabs show, and in what order, is lib/nav's (drawn by SidebarNav): Depth's reveals, the
  // Dev tab's developer mode, and what the user pinned or hid.
  const { modelsVisible, setModelsVisible, system, accent, colorblind } = useTheme();
  const whatsNew = useRef<HTMLButtonElement>(null);
  // The conversation awaiting a delete confirmation (null = no dialog open). Held here so the row's
  // hover trash and the confirm modal stay a local concern; the actual purge is `onDelete` (App owns
  // the mutation + list refresh + reselecting after the active chat is deleted).
  const [pendingDelete, setPendingDelete] = useState<Conversation | null>(null);
  // What PM remembers from that chat, and whether it goes too.
  const [remembered, setRemembered] = useState(0);
  const [memoriesToo, setMemoriesToo] = useState(false);
  const deletes = pendingDelete?.id ?? null;
  useEffect(() => {
    setRemembered(0);
    setMemoriesToo(false);
    if (deletes === null) return;
    let here = true;
    memoriesFromChat(deletes).then(
      (n) => here && setRemembered(n),
      () => {},
    );
    return () => {
      here = false;
    };
  }, [deletes]);
  // The conversation whose "move to project" picker is open (null = none). Like the delete flow, the
  // row's hover control and the picker modal stay local; the actual reassignment is `onMove` (the parent
  // owns the mutation + list refresh).
  const [pendingMove, setPendingMove] = useState<Conversation | null>(null);
  // The Projects section needs every project, not just those with chats: `list_projects` is
  // DISTINCT over documents, so the two inputs each cover a gap in the other (see chatNav.ts).
  // Loaded once and refreshed whenever the roster changes, which is when a new project can appear.
  const [knownProjects, setKnownProjects] = useState<string[]>([]);
  // Archived projects (#1018) leave this section, chats and all; their chats stay reachable from
  // the project itself, which Focus's Archive folder opens.
  const [archivedNames, setArchivedNames] = useState<string[]>([]);
  // The one archive path (it regenerates the briefing too), shared with Focus and the project page.
  const archiveProject = useArchiveProject();
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const rereadArchived = () =>
    listArchivedProjects()
      .then(setArchivedNames)
      .catch(() => {
        /* best-effort: nothing hidden */
      });
  useEffect(() => {
    if (view !== "chat") return;
    let alive = true;
    listProjects()
      .then((p) => alive && setKnownProjects(p))
      .catch(() => {
        /* best-effort: the union still covers every project that has a chat */
      });
    listArchivedProjects()
      .then((a) => alive && setArchivedNames(a))
      .catch(() => {
        /* best-effort: nothing hidden */
      });
    return () => {
      alive = false;
    };
  }, [view, conversations]);
  const projectGroups = useMemo(() => {
    const archived = archivedSet(archivedNames);
    return projectChats(conversations, knownProjects).filter(
      (g) => !isArchived(archived, g.project),
    );
  }, [conversations, knownProjects, archivedNames]);
  const unscoped = useMemo(() => globalChats(conversations), [conversations]);
  const fromFocus = useMemo(() => chatsFromFocus(conversations), [conversations]);
  // Settings renders as an overlay over a still-mounted Sidebar, so a read-at-mount would leave the
  // toggle looking broken until the user navigated away and back. Subscribe instead.
  const [briefingInSidebar, setBriefingInSidebar] = useState(readBriefingInSidebar);
  useEffect(() => subscribeBriefingPrefs(() => setBriefingInSidebar(readBriefingInSidebar())), []);

  // --- the calendar roster (was a "Calendars x/x" dropdown in the calendar header) --------------
  //
  // The sidebar reads the roster itself rather than having CalendarView lift `overview`/`hidden` up
  // through App and back down — structurally the same shape as the `listProjects()` effect above, and
  // it keeps the calendar's state where it already lives. Only while the Calendar tab is open: the
  // sidebar never unmounts, so rendering it always would make it a permanent app-wide widget.
  const appSuggested = useAppSuggested();
  const [calOverview, setCalOverview] = useState<CalendarOverview | null>(null);
  const [managed, setManaged] = useState<Managed | null>(null);
  const [calHidden, setCalHidden] = useState<Set<string>>(readHidden);
  const [rosterOpen, setRosterOpen] = useState(readRosterOpen);
  useEffect(() => {
    if (view !== "calendar") return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    const load = () =>
      calendarOverview()
        .then((o) => alive && setCalOverview(o))
        .catch(() => {
          /* best-effort: no roster simply means no block */
        });
    void load();
    // A calendar ticked or unticked in Settings → Connectors, or a sync that found a new one, says so
    // here. Settings opens over this still-mounted sidebar, so reading only on the way into the tab
    // left an unticked calendar listed until PM restarted.
    void onCalendarSynced(() => void load())
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [view]);
  const calOverlays = useCalendarOverlays(view === "calendar");
  // The grid writes the same set, and this sidebar is mounted alongside it, so follow the app-wide
  // signal writeHidden emits — otherwise the two lists would disagree until a remount.
  useEffect(() => {
    const sync = () => setCalHidden(readHidden());
    window.addEventListener("pm:settings-changed", sync);
    return () => window.removeEventListener("pm:settings-changed", sync);
  }, []);
  function toggleCalendar(ids: readonly string[], shown: boolean) {
    const next = withShown(calHidden, ids, shown);
    setCalHidden(next);
    writeHidden(next); // announces, so the grid follows
  }
  const calCount = rosterCount(calOverview?.calendars ?? [], calHidden);
  // Pure functions of the id SET (sorted internally), so this map provably matches the grid's without
  // any plumbing between them.
  const calColorOf = useMemo(() => {
    const calendars = calOverview?.calendars ?? [];
    const ids = calendars.map((c) => c.id);
    const map = sourceColors(ids, system, accent, colorblind);
    const mods = modColors(
      otherMods(calOverlays).map((o) => o.source),
      calendars,
      system,
      accent,
      colorblind,
    );
    // The Personal Manager rows take the colours their entries have on the calendar (as
    // CalendarView's `colorOf` does), not the grey fallback for an unknown calendar.
    return (id: string) => {
      if (id === MILESTONE_CALENDAR_ID) return milestoneColor(system, colorblind);
      if (id === PINBOARD_CALENDAR_ID) return pinboardColor(system, colorblind);
      if (id === TASK_CALENDAR_ID) return taskColor(system, colorblind);
      if (id === BIRTHDAY_CALENDAR_ID) return birthdayColor(system, colorblind);
      return mods.get(id) ?? map.get(id) ?? "var(--ink4)";
    };
  }, [calOverview, calOverlays, system, accent, colorblind]);
  const calShapeOf = useMemo(() => {
    const slots = sourceShapeIndex(calOverview?.calendars.map((c) => c.id) ?? []);
    return (id: string) => slots.get(id);
  }, [calOverview]);
  const chatRow = (c: Conversation) => (
    <ConversationRow
      key={c.id}
      conversation={c}
      active={c.id === activeId}
      onSelect={onSelect}
      onMove={setPendingMove}
      onDelete={setPendingDelete}
      onRename={onRename ? (conv) => onRename(conv.id) : undefined}
    />
  );

  function onModelsMenu(e: ReactMouseEvent) {
    if (!wantsAppMenu(e)) return;
    openContextMenu(e, say("Models in use"), [
      { label: say("Change the models…"), onSelect: onOpenModels },
      {
        label: say("Hide"),
        onSelect: () => {
          setModelsVisible(false);
          // They take the keyboard's place with them: it goes to the next row.
          setTimeout(() => whatsNew.current?.focus(), 0);
        },
      },
    ]);
  }

  return (
    <>
      <aside
        aria-label={say("Sidebar")}
        // Wherever nothing of its own answers a right-click, the list of tabs does.
        onContextMenu={(e) => tabsMenu.current?.(e)}
        style={{ width }}
        // The width is a share of the window, but never less than the tab names need: a floor in rem, so
        // it follows the text size, where a share of a small window did not (every name cut short).
        className={cn(
          "pm-side relative flex h-full min-w-[8rem] flex-col overflow-hidden [container:pm-side/inline-size]",
          PANE_LAYER,
        )}
      >
        {/* Right-edge grip: drag to resize; drag all the way to the window edge to snap it shut. */}
        <div
          onPointerDown={onStartResize}
          role="separator"
          aria-orientation="vertical"
          aria-label={say("Resize sidebar")}
          data-help="sidebar-resize"
          title={say("Drag to resize · drag to the edge to hide")}
          className={`absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_45%,transparent)] ${
            resizing ? "bg-[color-mix(in_oklab,var(--accent)_60%,transparent)]" : ""
          }`}
        />
        {/* Search sits directly under the window chrome. The name-and-Alpha badge that used to be
          above it is gone — the chrome carries both a few pixels higher, now with the version
          number attached, and two of them side by side was the same fact stated twice. What that
          left behind was a row rendered UNCONDITIONALLY to hold the New button, which only appears
          on two tabs: every other tab paid its full height as blank space between the chrome and
          Search, and on the two tabs that did show it, one control pushed the whole sidebar down to
          claim a line of its own. New now lives on the Chats row below, where it belongs, and the
          padding here is even with the nav (`p-2` here, `px-2` there). */}
        <div className="pm-side-search shrink-0 p-2">
          <button
            onClick={onOpenPalette}
            data-help="sidebar-search"
            title={say("Search and jump to any project, file, conversation, or calendar event")}
            // A container, so a narrow sidebar can put the hint away instead of spilling it out.
            className="pm-search @container flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-1.5 text-left text-sm text-ink3 hover:text-ink2"
          >
            <span>{say("Search…")}</span>
            {/* Out of sight, not removed, so the button's name is the same at every width. */}
            <span className="sr-only shrink-0 font-num text-xs text-ink3 @[7.5rem]:not-sr-only">
              {SHORTCUT_HINT}
            </span>
          </button>
        </div>

        {/* Nav + conversations share one scroller: with every optional tab shown, a short window or a
          large text size used to push the footer (What's New / Settings) past the bottom edge, where
          the shell's `overflow-hidden` clipped it and left no way to reach it. `min-h-0` is what lets
          this shrink below its content so the scrollbar appears; the app-wide axis normaliser
          (installed once in App) covers wheel behaviour, so nothing is wired per-surface here.
          The floor is about three nav rows: without one, a tall footer (the Calendar tab's list, at
          a large text size) took the whole height and left no navigation on screen. */}
        <div className="pm-scroll-shade flex min-h-[7rem] flex-1 flex-col overflow-y-auto overflow-x-hidden">
          <SidebarNav
            view={view}
            onNavigate={onNavigate}
            reviewCount={reviewCount}
            peopleCount={peopleCount}
            onNew={onNew}
            menuRef={tabsMenu}
          />

          <div className="px-2">
            {/* The Chats tab shows two sections — your projects, and the chats that belong to no
              project. An OPEN project keeps the old single flat list, fed from App's project chat
              session: in there the sidebar is that project's own history, and a Projects section
              listing every other project would just be a way to leave. */}
            {view === "chat" && (
              <div data-help="conversations-list">
                {/* A failed Archive from a project's menu is said here: the entry would otherwise just
                  stay put, and the menu click would look like it did nothing. */}
                {archiveError && (
                  <p role="alert" className="mb-1 px-2 text-xs text-st-blocked">
                    {archiveError}
                  </p>
                )}
                <ChatSection
                  id="projects"
                  title={say("Projects")}
                  count={projectGroups.length}
                  empty={say("No projects yet.")}
                  defaultOpen={!minimal}
                >
                  {projectGroups.map((g) => (
                    // One menu per entry (Open, Archive); the Menu key / Shift+F10 on the entry's
                    // button bubbles to this wrapper.
                    <div
                      key={g.project}
                      onContextMenu={(e) => {
                        if (!wantsAppMenu(e)) return;
                        const entry = e.currentTarget;
                        openContextMenu(
                          e,
                          say("Project {project}", { project: projectName(g.project) }),
                          projectMenuItems({
                            open: () => onOpenProject(g.project),
                            archive: () => {
                              setArchiveError(null);
                              // The archived entry leaves the list and takes keyboard focus with it, so
                              // it goes to the next project, else the one before, else the section's
                              // own toggle. Picked now, while the entry is still in the list.
                              const next =
                                entry.nextElementSibling?.querySelector("button") ??
                                entry.previousElementSibling?.querySelector("button") ??
                                entry
                                  .closest("[data-help='conversations-list']")
                                  ?.querySelector("button");
                              archiveProject(g.project, true, rereadArchived)
                                .then(() =>
                                  // After React has removed the entry; only when focus was lost with
                                  // it, never taken from somewhere the person has since moved to.
                                  setTimeout(() => {
                                    const at = document.activeElement;
                                    if (!at || at === document.body || !at.isConnected) {
                                      next?.focus();
                                    }
                                  }, 0),
                                )
                                .catch((err) =>
                                  setArchiveError(
                                    say("Couldn't archive {project}: {x}", {
                                      project: projectName(g.project),
                                      x: err instanceof Error ? err.message : String(err),
                                    }),
                                  ),
                                );
                            },
                          }),
                        );
                      }}
                    >
                      <NavItem
                        active={false}
                        onClick={() => onOpenProject(g.project)}
                        className="mb-1"
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate" title={projectName(g.project)}>
                            {projectName(g.project)}
                          </span>
                          {g.chats.length > 0 && (
                            <span
                              className="shrink-0 font-num text-xs text-ink3"
                              title={sayCount(
                                g.chats.length,
                                "{n} chat in this project",
                                "{n} chats in this project",
                              )}
                            >
                              {g.chats.length}
                            </span>
                          )}
                        </span>
                      </NavItem>
                    </div>
                  ))}
                </ChatSection>

                <ChatSection
                  id="global"
                  title={say("Global chats")}
                  count={unscoped.length}
                  empty={say("No global chats yet.")}
                  defaultOpen
                >
                  {unscoped.map(chatRow)}
                </ChatSection>

                {/* What the Focus box looked up on the web. Folded, because its answers are in Focus. */}
                {fromFocus.length > 0 && (
                  <ChatSection
                    id="focus"
                    title={say("From Focus")}
                    count={fromFocus.length}
                    empty=""
                    defaultOpen={false}
                  >
                    {fromFocus.map(chatRow)}
                  </ChatSection>
                )}
              </div>
            )}
            {view === "project" && (
              <div data-help="conversations-list">
                {/* The project's own New, over the project's own list. Until now the ONLY unconditional
                  way to start a project chat was the sidebar's top New button, which read as a global
                  control; the only other route was the "this conversation has been idle — start a new
                  one?" prompt in ProjectView, which by definition isn't there when you want it. */}
                <div className="flex items-center justify-between gap-1 px-2 pb-1 pt-2">
                  <p className="min-w-0 truncate text-xs font-semibold text-ink3">
                    {say("Conversations")}
                  </p>
                  <button
                    onClick={onNewProjectChat}
                    data-help="sidebar-new-project-chat"
                    title={say("New conversation in this project")}
                    aria-label={say("New conversation in this project")}
                    className="shrink-0 rounded-[var(--radius-sm)] px-1 py-0.5 text-xs text-ink3 transition hover:bg-surface hover:text-ink"
                  >
                    {say("+ New")}
                  </button>
                </div>
                {conversations.length === 0 && (
                  <p className="px-2 py-2 text-xs text-ink3">{say("No conversations yet.")}</p>
                )}
                {conversations.map((c) => (
                  <ConversationRow
                    key={c.id}
                    conversation={c}
                    active={c.id === activeId}
                    onSelect={onSelect}
                    onMove={setPendingMove}
                    onDelete={setPendingDelete}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* The footer gives way when the window is too short for it and the floor above. The calendar
          list is what shrinks; the rest keeps its size, and the footer itself scrolls only if even
          that is too tall. */}
        <div className="pm-side-foot flex min-h-0 flex-col overflow-y-auto overflow-x-hidden border-t border-border p-2">
          {/* The calendar roster, above the briefing. Collapsible and capped with its own scroller:
            `calendar_overview` returns EVERY registered calendar for every connected source with no
            `selected` filter, so a couple of Google accounts plus a feed is comfortably 15-25 rows —
            enough to push the model rows, What's New and Settings off the bottom of a fixed-height
            footer. Unselected calendars are filtered out: they mirror no events and can never show
            one, which is far more conspicuous inline than it was inside a popover. */}
          {view === "calendar" && calOverview && (
            <div
              // Open, its floor is the heading and one row of the list.
              className={`mb-1 flex flex-col border-b border-border pb-2 ${
                rosterOpen ? "min-h-[4.75rem]" : "shrink-0"
              }`}
              data-help="calendar-filter"
            >
              {/* Controlled, not `defaultOpen`: this block unmounts whenever you leave the Calendar
                tab, so an uncontrolled fold reseeded itself open on the way back. The state lives in
                Sidebar (which never unmounts) AND in localStorage, so the choice survives both a tab
                change and a restart. */}
              <Collapsible
                title={say("Calendars")}
                meta={`${calCount.shown}/${calCount.total}`}
                open={rosterOpen}
                onOpenChange={(o) => {
                  setRosterOpen(o);
                  writeRosterOpen(o);
                }}
                // Carries the block's height through to the list, which is the part that scrolls. The
                // heading takes a little more width in a small window, so its count stays beside it and
                // the list keeps its rows; where the two still don't fit, the count goes below.
                className="min-h-0 [&>button]:flex-wrap [@media(max-width:50rem)]:[&>button]:-mx-1 [@media(max-width:50rem)]:[&>button]:w-auto [@media(max-width:50rem)]:[&>button]:gap-x-1 [&>div]:min-h-0 [&>div>div]:flex [&>div>div]:min-h-0 [&>div>div]:flex-col"
              >
                <div className="max-h-64 min-h-0 overflow-y-auto">
                  <CalendarSourceList
                    accounts={calOverview.accounts}
                    calendars={calOverview.calendars}
                    overlays={calOverlays}
                    hidden={calHidden}
                    onToggle={toggleCalendar}
                    colorOf={calColorOf}
                    shapeOf={calShapeOf}
                    hideUnselected
                    editing={calOverview.editing}
                    onManage={setManaged}
                  />
                </div>
              </Collapsible>
            </div>
          )}
          {/* Today's briefing, off by default and switched on in Settings. It sits at the top of the
            footer — above the model rows at Day/Everything, above What's New at Glance — so it is
            pinned outside the scroller above and stays put whichever tab is open. With
            `hideWhenEmpty`, `Briefing` renders nothing at all while there's no briefing yet (the
            Focus card is where a first run and a failure show). The divider is its own class, not
            a wrapper's, so an enabled-but-empty store leaves no stray box or divider behind. */}
          {briefingInSidebar && (
            <Briefing
              variant="panel"
              hideWhenEmpty
              className="mb-1 shrink-0 border-b border-border px-1 pb-2"
            />
          )}
          {/* The model footer is an optional feature reveal. It follows the Depth preset by default,
            but is a switch of its own in Settings → Look, and on a right-click, so you can see which
            model is answering on Glance, or hide it on Everything. Gate the entire button (not just the
            rows) so no empty, hover-highlighting ghost box is left behind and the divider sits
            directly above "What's New". */}
          {modelsVisible && (
            <button
              onClick={onOpenModels}
              onContextMenu={onModelsMenu}
              data-help="sidebar-models"
              title={say("Models in use. Click to change, right-click to hide")}
              // A container, so a row with no room for the model's name beside its label puts it below.
              className="@container mb-1 w-full shrink-0 rounded-[var(--radius-sm)] px-3 py-1.5 text-left hover:bg-surface [@media(max-height:40rem)]:py-0.5"
            >
              {/* `id` is the OpenRouter list; `local` is what routing will really reach for. The
                rows used to render `id` unconditionally with no access to routing at all, so a
                machine answering every turn from its own GPU displayed a cloud model's name — and
                read together with "Local connected" below, the footer stated the exact inverse of
                what was happening. */}
              <ModelRow
                role={say("Chat")}
                id={chatModel}
                local={localAi?.chat_local_model ?? null}
                awaitingModel={awaitsLocalModel(localAi, "chat")}
                activity={localModelActivity(localAi, "chat")}
                power={powerTag(localAi, "chat")}
                parked={localAi ? powerOf(localAi).chat.local_model : null}
                fallbacks={chatFallbacks}
                via={chatVia}
                viaTitle={chatViaTitle}
                viaDue={chatViaDue}
              />
              <ModelRow
                role={say("Background")}
                id={backgroundModel}
                local={localAi?.background_local_model ?? null}
                awaitingModel={awaitsLocalModel(localAi, "background")}
                activity={localModelActivity(localAi, "background")}
                power={powerTag(localAi, "background")}
                parked={localAi ? powerOf(localAi).background.local_model : null}
                fallbacks={backgroundFallbacks}
                via={backgroundVia}
                viaTitle={backgroundViaTitle}
                viaDue={backgroundViaDue}
              />
              <LocalRow status={localAi} />
            </button>
          )}
          <button
            ref={whatsNew}
            onClick={onOpenWhatsNew}
            data-help="sidebar-whats-new"
            // A short window takes the footer's padding in, so the models' second lines don't push
            // Settings out of sight.
            className="w-full shrink-0 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm text-ink3 hover:bg-surface hover:text-ink [@media(max-height:40rem)]:py-1"
          >
            {say("What's New")}
          </button>
          <button
            onClick={onOpenSettings}
            data-help="sidebar-settings"
            className="flex w-full shrink-0 items-center gap-2 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm text-ink3 hover:bg-surface hover:text-ink [@media(max-height:40rem)]:py-1"
          >
            <span className="min-w-0 flex-1 truncate">{say("Settings")}</span>
            {/* A better-fitting local model is available (#437). A quiet dot, never a count or a
              badge — it points at somewhere worth looking, it doesn't demand anything. It clears
              the moment the suggestion is dismissed. */}
            {appSuggested && <AttentionDot label={APP_SUGGESTED} />}
            {!appSuggested && betterFit && (
              <AttentionDot label={say("A better-fitting local model is available")} />
            )}
            {!appSuggested && !betterFit && sheetsNudge && (
              <AttentionDot label={say("A Google account needs reconnecting to index Sheets")} />
            )}
            {!appSuggested && !betterFit && !sheetsNudge && contactsNudge && (
              <AttentionDot label={say("A contacts account needs reconnecting")} />
            )}
          </button>
        </div>
      </aside>
      {/* Beside the sidebar, not in it: its layer would hold their scrim inside it. */}
      <ConfirmDialog
        open={pendingDelete != null}
        title={say("Delete this conversation?")}
        danger
        confirmLabel={say("Delete")}
        onConfirm={() => {
          const id = pendingDelete?.id;
          setPendingDelete(null);
          if (id != null) onDelete(id, memoriesToo);
        }}
        onClose={() => setPendingDelete(null)}
      >
        {pendingDelete && (
          <p className="text-ink2">
            {say(
              "“{title}” and its messages will be permanently deleted, along with anything it added to search. This can’t be undone.",
              { title: pendingDelete.title },
            )}
          </p>
        )}
        {remembered > 0 && (
          <div className="mt-3" data-help="chat-delete-memories">
            <p className="text-ink2">
              {sayCount(
                remembered,
                "PM remembers one thing from this chat. It stays in Teach, without the link to the chat.",
                "PM remembers {n} things from this chat. They stay in Teach, without the link to the chat.",
              )}
            </p>
            <label className="mt-2 flex items-center gap-2 text-sm text-ink2">
              <input
                type="checkbox"
                className="accent-accent"
                checked={memoriesToo}
                onChange={(e) => setMemoriesToo(e.target.checked)}
              />
              {sayCount(remembered, "Delete it as well", "Delete them as well")}
            </label>
          </div>
        )}
      </ConfirmDialog>

      {managed && calOverview && (
        <CalendarDialog
          what={managed}
          allowed={!!calOverview.managing?.includes(managed.account.id)}
          onAllowed={() =>
            void calendarOverview()
              .then(setCalOverview)
              .catch(() => {})
          }
          onClose={() => setManaged(null)}
        />
      )}

      {pendingMove && (
        <MoveConversationDialog
          conversation={pendingMove}
          onClose={() => setPendingMove(null)}
          onMove={(project) => {
            const id = pendingMove.id;
            setPendingMove(null);
            onMove(id, project);
          }}
        />
      )}
    </>
  );
}

/** The footer rows' label column, one width so the model names line up: wide enough for
 *  "Background", and in em so it follows the text size. */
const FOOTER_LABEL = "pm-foot-label w-[6.5em] shrink-0 text-ink3";

/** A footer row, and its value: beside the label, or on a line of its own where the footer is too
 *  narrow for both (the value was cut to nothing). */
const FOOTER_ROW =
  "flex items-center gap-1.5 text-xs leading-5 @max-[10rem]:-mx-2 @max-[10rem]:flex-wrap @max-[10rem]:leading-4";
const FOOTER_VALUE = "min-w-0 flex-1 truncate @max-[10rem]:basis-full";

/** One line of the footer model tag: role label, active model, what it is doing, fallback count. */
function ModelRow({
  role,
  id,
  local,
  awaitingModel,
  activity,
  power,
  parked,
  fallbacks,
  via,
  viaTitle,
  viaDue,
}: {
  role: string;
  id: string | null;
  /** The local model this role will really reach for, when routing sends it there. */
  local: string | null;
  /** The role is routed to a local model and nothing answers it until one is picked (D7). */
  awaitingModel: boolean;
  /** What that model is doing right now, or `null` when there is nothing PM can honestly say. */
  activity: LocalModelActivity | null;
  /** What the On battery policy is doing to this role, or `null` when nothing (#432). */
  power: PowerTag | null;
  /** The role's bound local model, which the policy has parked while `power` is "on_battery". */
  parked: string | null;
  fallbacks: number;
  /** The direct provider answering this role from the cloud, when there is one. */
  via: string | null;
  /** The route's own hover text, and whether it is one to look at (free or paused). */
  viaTitle: string | null;
  viaDue: boolean;
}) {
  // On battery the backend already reports no local model for a moved role, so `shown` is the cloud
  // model answering and `activity` is null — only the title and the chip need to say why.
  const shown = local ?? id;
  const inCloud = inOllamaCloud(local);
  // "Loaded" and "not loaded" are about this server's own memory, which a model in Ollama's cloud
  // never takes.
  const doing = inCloud && activity !== "answering" ? null : activity;
  const title = awaitingModel
    ? say("Nothing answers this until you pick a model. Click to choose one.")
    : power === "on_battery"
      ? onBatteryRowTitle(id, parked)
      : local
        ? // "This computer" is this very row, not a cloud fallback beside the model it runs.
          `${local} — ${inCloud ? say("runs in {ollamacloud}, through Local AI", { ollamacloud: OLLAMA_CLOUD }) : say("running on Local AI")}${id && !isThisComputerName(id) ? say("; {id} is the cloud fallback", { id }) : ""}`
        : id
          ? via
            ? viaTitle
              ? `${id}: ${viaTitle}`
              : say("{id}, straight to {replace} with your own key", {
                  id,
                  replace: via.replace(/ direct$/, ""),
                })
            : id
          : say("Using the default model");
  return (
    <div className={FOOTER_ROW}>
      <span className={FOOTER_LABEL}>{role}</span>
      {/* A role with nothing to answer it never shows the cloud model's name: that would read as
          the cloud answering, which is the one thing the Local AI switch promises it won't do. */}
      <span
        className={`${FOOTER_VALUE} ${awaitingModel ? "text-ink3" : "text-ink3"}`}
        title={title}
      >
        {awaitingModel ? say("pick a model") : shown ? shortModel(shown) : say("default")}
      </span>
      {/* The live half. It renders NOTHING at all when PM cannot honestly answer — a role using
          cloud, an endpoint with no `/api/ps`, or nothing observed recently enough to repeat — so a
          row that used to say only a model name still says only a model name. Answering gets the
          same soft accent chip the fallback count wears; the three resting states stay quiet text,
          because "not loaded" is ordinary and a permanently highlighted footer is noise. */}
      {inCloud && (
        <span className="shrink-0 text-[0.625rem] text-ink3" title={title}>
          {OLLAMA_CLOUD}
        </span>
      )}
      {doing && (
        <span
          className={
            doing === "answering"
              ? "shrink-0 rounded-[var(--radius-sm)] bg-accent-soft px-1 text-[0.625rem] text-accent-text"
              : "shrink-0 text-[0.625rem] text-ink3"
          }
          title={ACTIVITY_DETAIL[doing]}
        >
          {ACTIVITY_LABEL[doing]}
        </span>
      )}
      {/* The On battery marks wear the RESTING style: a deliberate policy, never the accent
          "answering" chip and never `--st-look`, which is the failure family's colour. */}
      {power === "on_battery" && (
        <span className="shrink-0 text-[0.625rem] text-ink3" title={powerDetail(parked)}>
          {say("on battery")}
        </span>
      )}
      {power === "kept_local" && (
        <span className="shrink-0 text-[0.625rem] text-ink3" title={keptLocalTitle(local)}>
          {inCloud ? say("not moved") : say("kept local")}
        </span>
      )}
      {/* Only said when the cloud model is what answers: a local model answering needs no route. */}
      {via && !local && !awaitingModel && (
        <span
          className={`shrink-0 font-num text-[0.625rem] ${viaDue ? "text-st-due" : "text-ink3"}`}
          title={title}
        >
          {via}
        </span>
      )}
      {/* The fallbacks are cloud models, and none of them answers a role waiting for a pick. */}
      {!awaitingModel && fallbacks > 0 && (
        <span
          className="shrink-0 rounded-[var(--radius-sm)] bg-accent-soft px-1 font-num text-[0.625rem] text-accent-text"
          title={sayCount(
            fallbacks,
            "{n} fallback: PM tries the next row when this one can't answer",
            "{n} fallbacks: PM tries the next row when this one can't answer",
          )}
        >
          +{fallbacks}
        </span>
      )}
    </div>
  );
}

/** The local-endpoint status line in the model footer (#297). Renders NOTHING unless an endpoint is
 *  configured (the zero-pixel contract). "resting" is the dead-host cooldown, during which background
 *  work goes to cloud — the honest signal a user who chose local wants to see; "resting for
 *  background work" is the same for background work alone. */
function LocalRow({ status }: { status: LocalLlmStatus | null }) {
  const state = localEndpointState(status);
  if (state === null) return null;
  const label = LOCAL_STATE_LABEL[state];
  // "Local" would be untrue of the models when every one in use runs in Ollama's cloud.
  const models = [
    status?.power?.chat.local_model ?? status?.chat_local_model,
    status?.power?.background.local_model ?? status?.background_local_model,
  ].filter(Boolean);
  const cloud = models.length > 0 && models.every((m) => inOllamaCloud(m));
  return (
    <div className={FOOTER_ROW}>
      <span className={FOOTER_LABEL}>{cloud ? "Ollama" : say("Local")}</span>
      <span
        className={FOOTER_VALUE}
        style={{ color: `var(${LOCAL_STATE_TOKEN[state]})` }}
        title={
          cloud
            ? say("Model server status — click to manage in Settings")
            : say("Local model endpoint status — click to manage in Settings")
        }
      >
        {label}
      </span>
    </div>
  );
}

/** The "move a chat into a project (or back to global)" picker (card B, chat transfer). Fetches the
 *  project list lazily on open, defaults the selection to the chat's current home, and only enables
 *  Move when the target actually changes. The reassignment itself is the parent's `onMove`. */
function MoveConversationDialog({
  conversation,
  onClose,
  onMove,
}: {
  conversation: Conversation;
  onClose: () => void;
  onMove: (project: string | null) => void;
}) {
  // null = still loading the project list; [] = loaded, none exist yet.
  const [projects, setProjects] = useState<string[] | null>(null);
  const current = conversation.project ?? "";
  const [target, setTarget] = useState(current);

  useEffect(() => {
    let alive = true;
    listProjects()
      .then((p) => alive && setProjects(p))
      .catch(() => alive && setProjects([]));
    return () => {
      alive = false;
    };
  }, []);

  // Always offer the chat's own project even if `list_projects` doesn't surface it (e.g. a project with
  // no ingested docs yet), so the current home is representable and "unchanged" is detectable.
  const options =
    projects == null
      ? []
      : current !== "" && !projects.includes(current)
        ? [current, ...projects]
        : projects;

  return (
    <Dialog
      open
      onClose={onClose}
      widthClassName="max-w-md"
      title={say("Move conversation")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => onMove(target === "" ? null : target)}
            disabled={projects == null || target === current}
          >
            {say("Move")}
          </Button>
        </>
      }
    >
      <p className="mt-2 text-sm leading-relaxed text-ink3">
        {say(
          "Choose where “{title}” lives. A project chat searches only that project’s files; a global chat searches everything. Past messages stay put — only where it’s filed changes.",
          { title: conversation.title },
        )}
      </p>
      <Select
        className="mt-4 w-full"
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        disabled={projects == null}
        aria-label={say("Destination project")}
      >
        <option value="">{say("No project (global)")}</option>
        {options.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </Select>
    </Dialog>
  );
}
