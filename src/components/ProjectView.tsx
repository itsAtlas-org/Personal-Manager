// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useMemo, useRef, useState } from "react";
import { ChatAccessButton } from "./ChatAccessButton";
import { ChatAccessCard } from "./ChatAccessCard";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";
import { QueuedMessages } from "./QueuedMessages";
import { ContextMeter } from "./ContextMeter";
import { ProviderChip } from "./ProviderChip";
import { ThinkingToggle } from "./ThinkingToggle";
import { FallbackStrip } from "./FallbackStrip";
import { RetrievalExplainPanel } from "./RetrievalExplainPanel";
import {
  listArchivedProjects,
  listDocuments,
  listMilestones,
  listProjectOverviews,
  listProjects,
  listTasks,
  onTasksChanged,
  reapDeletedVaultDocuments,
  setDocumentMetadata,
} from "../lib/ipc";
import { archivedSet, isArchived } from "../lib/archivedProjects";
import { useResizable } from "../lib/useResizable";
import { useSidebarSplit } from "../lib/useSidebarSplit";
import { idleSince } from "../lib/chatSession";
import type { ProjectChat } from "../lib/useProjectChat";
import type { Document, LocalLlmStatus, Milestone, ProjectOverview } from "../lib/types";
import { Button, Callout, StatusBadge } from "./ui";
import { formatDateOnly } from "../lib/format";
import { effectiveImportance } from "../lib/focusSort";
import { ImportancePicker } from "./ImportancePicker";
import { LinkedBadge, ProjectPicker, projectsOf } from "./ProjectPicker";
import { MilestoneList } from "./MilestoneList";
import { MeetingPopup, ProjectMeetingsPanel, type MeetingsPanelHandle } from "./ProjectMeetings";
import { useProjectMeetings } from "../lib/useProjectMeetings";
import { useProjectPeople } from "../lib/useProjectPeople";
import { CoreTaskList } from "./tasks/CoreTaskList";
import { subscribeUntilCleanup } from "../lib/subscribe";
import { TagEditor } from "./TagEditor";
import { ChatBadge } from "./ChatBadge";
import { DeleteDocumentButton, DeleteDocumentDialog } from "./DeleteDocumentDialog";
import { ProjectEntriesPanel } from "./ProjectEntries";
import { ProjectPeoplePanel } from "./ProjectPeople";
import { WatchDialog } from "./WatchDialog";
import { TrackDialog } from "./TrackDialog";
import { TrackedLists } from "./TrackedLists";
import { rowsByMilestone, trackItem, useTrackedIn, type TrackAsk } from "../lib/tracking";
import { OldVersionBadge } from "./DocumentVersion";
import { CollapseTab } from "./CollapseTab";
import { importanceWord, rankImportance } from "../lib/importance";
import { useReader } from "../lib/reader";
import { useArchiveProject } from "../lib/archiveProject";
import { openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { documentMenuItems, documentMenuLabel } from "../lib/documentMenu";
import { useEntriesInProject } from "../lib/entryFiling";
import { useWatching, watchItem, type WatchAsk } from "../lib/watching";
import { useDocumentsLeft, useDocumentWrites, withWritten } from "../lib/documentWrites";
import { editDocument } from "../lib/docEditor/shown";
import {
  readMilestoneSort,
  milestoneVisibility,
  readShowCompletedMilestones,
  writeMilestoneSort,
  writeShowCompletedMilestones,
  type MsSort,
  type MsSortKey,
} from "../lib/milestonePrefs";
import { useDepth } from "../theme";
import { useLearningToolsVisible } from "../lib/nav";
import { say, sayCount } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

const PROJECT_LIST_ID = "focus-projects";

type FileSortKey = "name" | "importance";
interface FileSort {
  key: FileSortKey;
  dir: "asc" | "desc";
}

interface Props {
  project: string;
  /** The project's scoped chat session (owned by App so the left sidebar can list it too). */
  chat: ProjectChat;
  /** Live local-endpoint status (#297), for the chat's fallback strip / provider chip / provenance
   *  footer. Passed from App (the single subscription); `null`/unconfigured renders nothing. */
  localAi: LocalLlmStatus | null;
  /** A file to scroll to and briefly highlight (set by the command palette). */
  focusDocId?: number | null;
  /** Open a past chat a citation points to, at its cited turn — routes up to App's global chat view
   *  (the cited chat may not be this project's) (board card 7E PR3). */
  onOpenChatCitation?: (conversationId: number, turnId: number | null) => void;
  /** Switch chat to a larger-context model (the meter's Upgrade action). The same App handler the
   *  global chat uses — the chat list is a single global one, so both meters upgrade the same way. */
  onUpgrade: (modelId: string) => void | Promise<void>;
  onBack: () => void;
  /** Opens somebody's record in People, from the project's people. */
  onOpenPerson?: (uid: string) => void;
  /** Where documents are added, for the empty Files list. The button is drawn only when given. */
  onOpenDocuments?: () => void;
}

/** Per-project scoped view (spec §4): the project's files alongside a chat whose retrieval is
 *  confined to just this project — "everything narrows to just it". The scoped chat's session lives
 *  in App (so the left sidebar lists this project's conversations, like the global chat); this view
 *  renders the active thread plus the project's milestones and documents. */
export function ProjectView({
  project,
  chat,
  localAi,
  focusDocId,
  onOpenChatCitation,
  onUpgrade,
  onBack,
  onOpenPerson,
  onOpenDocuments,
}: Props) {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  /** The file the palette jumped to — flashed briefly, then cleared. */
  const [flashId, setFlashId] = useState<number | null>(null);
  const filesRef = useRef<HTMLUListElement>(null);
  const { atLeast, showMeta, showPower } = useDepth();
  // The focus-panel triage controls are the same learning tool as the Teach tab, so they
  // follow it: when the user trusts the AI's filing and hides it, these hide too (the
  // panel falls back to the read-only display below).
  const teachVisible = useLearningToolsVisible();
  // Existing project names for the power-depth project datalist (re-file autocomplete).
  const [projectNames, setProjectNames] = useState<string[]>([]);
  // Clicking a file opens the shared document reader onto it (mounted at app scope), so a user can
  // read a project's document without hunting for it in the Documents tab.
  const { openReader, current: readerDoc, onOpenProject } = useReader();
  // How the Files panel is ordered. Name A→Z by default; clicking a key again reverses it.
  const [sort, setSort] = useState<FileSort>({ key: "name", dir: "asc" });
  // The document whose delete is being confirmed, or null.
  const [deleting, setDeleting] = useState<Document | null>(null);
  const watching = useWatching();
  const entries = useEntriesInProject(project);
  const [watchAsk, setWatchAsk] = useState<WatchAsk | null>(null);
  const tracked = useTrackedIn(project);
  const trackedRows = useMemo(() => rowsByMilestone(tracked), [tracked]);
  const [trackAsk, setTrackAsk] = useState<TrackAsk | null>(null);
  // How the Milestones panel is ordered — deadline (soonest first) by default, remembered per device
  // FOR THIS PROJECT. Display-only: the backend sort_order is untouched (governing() reads it).
  //
  // Do NOT rely on a remount to re-read this. App's view boundary is keyed on the open project, so
  // today switching from A to B does remount — but that key exists to stop a crashed project
  // poisoning the next one, not to reset state here, and any change to it would silently leave B
  // inheriting A's sort through a lazy initialiser that never re-runs. Hence the explicit re-read on
  // `project`. And the write lives in the toggle rather than in a `[msSort]` effect: an effect would
  // fire AFTER the project changed and stamp the previous project's sort under the new one's name.
  const [msSort, setMsSort] = useState<MsSort>(() => readMilestoneSort(project));
  useEffect(() => setMsSort(readMilestoneSort(project)), [project]);
  // Whether completed ("met") milestones are shown; default true — the scroll-to-next below tucks
  // them above the fold rather than hiding history. Ignored under Manual sort, where the ↑/↓ reorder
  // needs every row.
  const [showCompleted, setShowCompleted] = useState(readShowCompletedMilestones);
  useEffect(() => writeShowCompletedMilestones(showCompleted), [showCompleted]);
  // Both prefs now live in the encrypted store, which can only be read once the vault is open — so
  // a view mounted before hydration lands (the common case at boot) started on the defaults. App
  // announces on `pm:settings-changed` when the real values arrive; follow it, exactly as Sidebar
  // and CalendarView do for the hidden-calendar set. The mount-effect write above cannot stamp its
  // default over a stored value in the meantime: `writeStored` drops every pre-hydration write.
  useEffect(() => {
    const sync = () => {
      setMsSort((cur) => {
        const next = readMilestoneSort(project);
        return next.key === cur.key && next.dir === cur.dir ? cur : next;
      });
      setShowCompleted(readShowCompletedMilestones());
    };
    window.addEventListener("pm:settings-changed", sync);
    return () => window.removeEventListener("pm:settings-changed", sync);
  }, [project]);
  // The right panel's width is a fraction of the window (drag the left edge to resize, stays
  // proportional on window resize), clamped so it can't get so narrow the content scrolls.
  const {
    width: asideWidth,
    startResize,
    resizing,
    collapsed: asideCollapsed,
    expand: expandAside,
  } = useResizable({
    storageKey: "pm.project.sidebarFrac",
    defaultFrac: 0.24,
    minFrac: 0.16,
    maxFrac: 0.5,
    edge: "left",
    collapsible: true,
  });
  // The sidebar's Milestones (top) / Files (bottom) split. The ratio is a hard pref across the app
  // (card 7E) — see useSidebarSplit. Only in play when the Milestones panel is shown.
  const {
    topFrac,
    containerRef: splitRef,
    startResize: startSplit,
    resizing: splitting,
  } = useSidebarSplit();

  function toggleSort(key: FileSortKey) {
    setSort((cur) =>
      cur.key === key
        ? { key, dir: cur.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "importance" ? "desc" : "asc" },
    );
  }

  function toggleMsSort(key: MsSortKey) {
    // Computed from `msSort` rather than via a functional updater, so the persist is a plain
    // side-effect that can't double-fire under StrictMode.
    const next: MsSort =
      msSort.key === key
        ? { key, dir: msSort.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "asc" };
    setMsSort(next);
    writeMilestoneSort(project, next);
  }

  const sortedDocs = useMemo(() => {
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...documents].sort((a, b) => {
      const c =
        sort.key === "importance"
          ? rankImportance(a.importance) - rankImportance(b.importance) ||
            a.title.localeCompare(b.title)
          : a.title.localeCompare(b.title);
      return c * factor;
    });
  }, [documents, sort]);

  // Milestones sorted for display only — the backend order (sort_order, id) is left untouched, so
  // governing()/status derivation is unaffected. Manual returns the array unchanged (already backend
  // order, so the ↑/↓ index math stays correct). Undated milestones sink to the bottom either way.
  const sortedMilestones = useMemo(() => {
    if (msSort.key === "manual") return milestones;
    const factor = msSort.dir === "asc" ? 1 : -1;
    return [...milestones].sort((a, b) => {
      if (msSort.key === "deadline") {
        const da = a.due_date?.slice(0, 10) ?? "";
        const db = b.due_date?.slice(0, 10) ?? "";
        if (da && db) {
          const c = da.localeCompare(db);
          if (c) return c * factor;
        } else if (!da && db) {
          return 1; // undated sinks, regardless of direction
        } else if (da && !db) {
          return -1;
        }
      } else {
        const c = a.label.localeCompare(b.label);
        if (c) return c * factor;
      }
      return a.sort_order - b.sort_order || a.id - b.id;
    });
  }, [milestones, msSort]);

  // The list actually shown, and whether the "Completed" checkbox is on screen. ONE predicate drives
  // both (milestoneVisibility), so the saved "hide completed" choice only ever applies while the
  // box that undoes it is visible: not at Glance, not with a single milestone, and not under
  // Manual sort, where the ↑/↓ reorder maps array indices to sort_order and must see every row.
  const msVisibility = useMemo(
    () => milestoneVisibility(sortedMilestones, { showMeta, showCompleted, sortKey: msSort.key }),
    [sortedMilestones, showMeta, showCompleted, msSort.key],
  );
  const displayMilestones = msVisibility.shown;

  // Moves when something the header's status turns on really changes, to read its card again. A
  // project's first list of milestones arriving is no change: that card was read with them.
  const [cardRevision, setCardRevision] = useState(0);
  const seenMilestones = useRef<{ project: string; list: string } | null>(null);
  const takeMilestones = (of: string, ms: Milestone[]) => {
    const list = JSON.stringify(ms);
    const seen = seenMilestones.current;
    seenMilestones.current = { project: of, list };
    if (seen?.project === of && seen.list !== list) setCardRevision((n) => n + 1);
    setMilestones(ms);
  };

  const refreshMilestones = () => {
    listMilestones(project)
      .then((ms) => takeMilestones(project, ms))
      .catch(() => {});
  };

  const { people, refresh: refreshPeople } = useProjectPeople(project);

  // The project's meetings, and the one whose details are open.
  const meetings = useProjectMeetings(project);
  // Where focus goes when the meeting it was on leaves the panel.
  const asideRef = useRef<HTMLElement>(null);
  const focusPanel = () => asideRef.current?.focus();
  const meetingsPanelRef = useRef<MeetingsPanelHandle>(null);
  const opened = meetings.open;
  // As the list has it now; once unlinked and gone from there, as it was clicked.
  const openEvent =
    opened &&
    ([...(meetings.data?.upcoming ?? []), ...(meetings.data?.suggested ?? [])].find(
      (m) => m.id === opened.meeting.id,
    ) ??
      opened.meeting);

  // Whether the project has any tasks, for the sidebar layout only (the Tasks panel's TaskList keeps
  // its own live list). Re-read on every task write, from any surface.
  const [hasTasks, setHasTasks] = useState(false);
  useEffect(() => {
    let live = true;
    const refresh = () => {
      listTasks(project)
        .then((t) => {
          if (live) setHasTasks(t.length > 0);
        })
        .catch(() => {});
    };
    refresh();
    const off = subscribeUntilCleanup(() => onTasksChanged(refresh));
    return () => {
      live = false;
      off();
    };
  }, [project]);

  // The milestones too, after any task write: a date moved on the pop-out Calendar says so this way,
  // and the rows must not keep the old day. A name half typed in a row stays.
  useEffect(() => {
    let live = true;
    const off = subscribeUntilCleanup(() =>
      onTasksChanged(() => {
        listMilestones(project)
          .then((ms) => {
            if (live) takeMilestones(project, ms);
          })
          .catch(() => {});
      }),
    );
    return () => {
      live = false;
      off();
    };
  }, [project]);

  // Reload just this project's documents — shared by the project-change effect and the delete
  // dialog, so a deleted file leaves the list immediately rather than lingering until a tab switch.
  // Membership, not just home (#275): a document linked into this project belongs in its file list
  // and in its chat's grounding, and this one predicate is what decides both for the panel.
  const belongsHere = (d: Document) => d.project === project || d.linked_projects.includes(project);

  const refreshDocuments = () => {
    // A vault file deleted outside PM leaves the list first (#1024); best-effort, never blocking.
    reapDeletedVaultDocuments()
      .catch(() => 0)
      .then(() => listDocuments())
      .then((all) => setDocuments(all.filter(belongsHere)))
      .catch((e) => chat.setError(String(e)));
  };

  // The document editor's saves, and what it filed here.
  useDocumentWrites((doc) => {
    // Filed somewhere else since this list was read, it goes.
    setDocuments((prev) =>
      belongsHere(doc) ? withWritten(prev, doc) : prev.filter((d) => d.id !== doc.id),
    );
  });

  useDocumentsLeft(refreshDocuments);

  useEffect(() => {
    // Load this project's documents and milestones. The chat session (App-owned) re-inits itself on
    // the same project change.
    refreshDocuments();
    refreshMilestones();
    refreshArchived();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  // Whether this project is archived (#1018) — the header says so and offers the way back, since an
  // archived project is opened from Focus's Archive folder and the Chats list no longer shows it.
  const [archived, setArchived] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const archiveProject = useArchiveProject();
  function refreshArchived() {
    listArchivedProjects()
      .then((names) => setArchived(isArchived(archivedSet(names), project)))
      .catch(() => {});
  }
  async function toggleArchived() {
    setArchiving(true);
    try {
      // The one archive path (it regenerates the briefing, which this button never did).
      await archiveProject(project, !archived);
      setArchived(!archived);
      setCardRevision((n) => n + 1);
      // An archived project gets no suggestions, and an unarchived one gets them back.
      void meetings.refresh();
    } catch (e) {
      chat.setError(String(e));
    } finally {
      setArchiving(false);
    }
  }

  // The card Focus has for this project, for the header's status and priority. Read when the project
  // opens and again when `cardRevision` moves; without it the header simply says less.
  const [card, setOverview] = useState<ProjectOverview | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const all = await listProjectOverviews();
        if (live) setOverview(all.find((p) => p.name === project) ?? null);
      } catch {
        if (live) setOverview(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [project, cardRevision]);
  // Never the last project's, while this one's is on its way.
  const overview = card?.name === project ? card : null;
  const nextStep = milestones
    .filter((m) => m.state !== "met" && m.due_date)
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!))[0];
  const priority = overview && effectiveImportance(overview);

  // When the palette opens this project to land on a file, scroll it into view
  // and flash it. Keyed on the docs too, so it fires once the list has rendered.
  useEffect(() => {
    if (focusDocId == null) return;
    setFlashId(focusDocId);
    filesRef.current
      ?.querySelector(`[data-doc-id="${focusDocId}"]`)
      ?.scrollIntoView({ block: "center" });
    const clear = setTimeout(() => setFlashId(null), 2500);
    return () => clearTimeout(clear);
  }, [focusDocId, documents]);

  // Project names for the power-depth re-file datalist; only needed while the triage controls show.
  useEffect(() => {
    if (!teachVisible || !showPower) return;
    listProjects()
      .then(setProjectNames)
      .catch(() => {});
  }, [teachVisible, showPower]);

  /** Persist a metadata change for one document (importance / tags / project) and reflect it
   *  locally. A metadata edit only rewrites front-matter — no re-embed. If a power-user re-files a
   *  document to a different project, it leaves this project's panel. */
  async function saveMeta(
    doc: Document,
    patch: Partial<Pick<Document, "project" | "linked_projects" | "tags" | "importance">>,
  ) {
    // The memberships are replaced wholesale by the backend, so every edit — even one that only
    // touches the importance — must pass the current list back or it would unlink the document.
    const nextProjects = patch.linked_projects
      ? [patch.project ?? doc.project, ...patch.linked_projects]
      : patch.project
        ? [patch.project, ...doc.linked_projects.filter((p) => p !== patch.project)]
        : projectsOf(doc);
    const [nextProject, ...nextAlso] = nextProjects;
    const nextTags = patch.tags ?? doc.tags;
    const nextImportance = patch.importance !== undefined ? patch.importance : doc.importance;
    try {
      const updated = await setDocumentMetadata(
        doc.id,
        nextProject,
        nextAlso,
        nextTags,
        nextImportance,
      );
      // Leaves the panel only when it no longer belongs here AT ALL. Testing `project !== project`
      // would drop every linked document on any edit, since its home is elsewhere by definition.
      setDocuments((docs) =>
        !belongsHere(updated)
          ? docs.filter((d) => d.id !== updated.id)
          : docs.map((d) => (d.id === updated.id ? updated : d)),
      );
    } catch (e) {
      chat.setError(String(e));
    }
  }

  // Reopening a chat idle > 24h offers a clean start (card 7E) — purely UX framing; the turns were
  // already indexed under card B. Only for a loaded, settled thread the user hasn't dismissed.
  const idleDate =
    atLeast("standard") &&
    chat.convId != null &&
    chat.streaming === null &&
    chat.dismissedIdleFor !== chat.convId
      ? idleSince(chat.messages, Date.now())
      : null;

  // Split the sidebar 50-50 (draggable) only when there are actual milestones, meetings, tasks or people to
  // balance against Files. With none, Files fills the space — the add-a-milestone, add-a-task and
  // add-a-person controls (Depth-gated) just sit above it at their natural height, no divider. So an empty project
  // doesn't waste half the sidebar.
  const hasMilestones = milestones.length > 0;
  const hasTopPane = hasMilestones || meetings.any || hasTasks || people.length > 0 || !!entries;
  const showAddMilestone = showMeta && !hasTopPane;

  const filesPanel = (
    <>
      <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">
        <h2 className="pm-h3 font-head text-sm font-semibold text-ink">{say("Files")}</h2>
        {documents.length > 1 && (
          <div className="flex items-center gap-2 text-xs text-ink3">
            <SortToggle label={say("Name")} sortKey="name" sort={sort} onSort={toggleSort} />
            <SortToggle
              label={say("Importance")}
              sortKey="importance"
              sort={sort}
              onSort={toggleSort}
            />
          </div>
        )}
      </div>
      {teachVisible && showPower && (
        <datalist id={PROJECT_LIST_ID}>
          {projectNames.map((name) => (
            <option key={name} value={projectName(name)} />
          ))}
        </datalist>
      )}
      {documents.length === 0 ? (
        <div className="flex flex-col items-start gap-2 px-4 py-2">
          <p className="text-xs text-ink3">
            {say("No documents in this project. Add some in Documents, then file them here.")}
          </p>
          {onOpenDocuments && (
            <Button variant="secondary" size="sm" onClick={onOpenDocuments}>
              {say("Go to Documents")}
            </Button>
          )}
        </div>
      ) : (
        <ul ref={filesRef} className="flex flex-col gap-0.5 px-2 pb-4">
          {sortedDocs.map((d) => (
            <li
              key={d.id}
              data-doc-id={d.id}
              onClick={() => openReader(d)}
              // The same menu as the Documents tab's rows. The keyboard route is the Menu key or
              // Shift+F10 on the focused row (or its Delete button); the triage inputs inside keep
              // the system menu.
              onContextMenu={(e) => {
                if (!wantsAppMenu(e)) return;
                openContextMenu(
                  e,
                  documentMenuLabel(d),
                  documentMenuItems(d, {
                    open: () => openReader(d),
                    editText: () => void editDocument(d),
                    // Inside this project, its own page is already the one on screen.
                    openProject: d.project !== project ? onOpenProject : undefined,
                    watch: watchItem(d, watching, setWatchAsk),
                    track: trackItem(d, setTrackAsk),
                    askDelete: () => setDeleting(d),
                  }),
                  { withFallback: true },
                );
              }}
              // Keyboard access without role="button" — the item can contain its own controls (the
              // triage inputs below), so open on Enter/Space only when the item itself has focus.
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  openReader(d);
                }
              }}
              className={`group cursor-pointer rounded-[var(--radius-sm)] px-2 py-1.5 transition-colors hover:bg-surface ${
                flashId === d.id
                  ? "bg-surface ring-1 ring-[color-mix(in_oklab,var(--accent)_50%,transparent)]"
                  : readerDoc?.id === d.id
                    ? "bg-accent-soft"
                    : ""
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {d.source_type === "chat" && <ChatBadge compact />}
                <span
                  className="min-w-0 flex-1 truncate font-head text-sm text-ink2"
                  title={d.title}
                >
                  {d.title}
                </span>
                {/* Only when this project is NOT the document's home: otherwise every row in a
                    single-project store would carry a badge that told the user nothing. */}
                {d.project !== project && <LinkedBadge home={d.project} />}
                {d.newer_version && <OldVersionBadge newer={d.newer_version.title} />}
                <DeleteDocumentButton onClick={() => setDeleting(d)} />
              </div>
              {teachVisible ? (
                // Manual triage, same controls as To review in Documents. Everyone gets the importance
                // toggle; Everything also gets project (re-file) + tags, like a row there.
                // Stop clicks here from bubbling to the row's open-reader handler.
                <div className="mt-1.5 flex flex-col gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {showPower && (
                    <div className="flex items-start gap-1.5 text-xs text-ink3">
                      <span className="shrink-0 pt-1">{say("Projects")}</span>
                      <ProjectPicker
                        // Inside this project, a "Primary <this project>" pill on every row just
                        // restates the heading. What's left is what you don't already know: the
                        // OTHER projects a file belongs to, and the input to add one.
                        hidePrimary={project}
                        value={projectsOf(d)}
                        onChange={(projects) => {
                          const [home, ...also] = projects;
                          void saveMeta(d, { project: home, linked_projects: also });
                        }}
                        suggestions={projectNames}
                        listId={PROJECT_LIST_ID}
                        label={say("Add a project to {title}", { title: d.title })}
                      />
                    </div>
                  )}
                  <ImportancePicker
                    value={d.importance}
                    onChange={(importance) => void saveMeta(d, { importance })}
                  />
                  {showPower && (
                    <TagEditor
                      tags={d.tags}
                      onChange={(tags) => void saveMeta(d, { tags })}
                      label={say("Add a tag to {title}", { title: d.title })}
                    />
                  )}
                </div>
              ) : (
                showMeta && (
                  <div className="flex gap-2 font-num text-xs text-ink3">
                    {d.importance && (
                      <span className="capitalize">{importanceWord(d.importance)}</span>
                    )}
                    <span>{sayCount(d.chunk_count, "{n} chunk", "{n} chunks")}</span>
                  </div>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      {watchAsk && (
        <WatchDialog ask={watchAsk} on={watching?.on ?? false} onClose={() => setWatchAsk(null)} />
      )}
      {trackAsk && <TrackDialog ask={trackAsk} onClose={() => setTrackAsk(null)} />}
      {deleting && (
        <DeleteDocumentDialog
          doc={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={refreshDocuments}
        />
      )}
    </>
  );

  const milestonesPanel = (
    // The side padding is a share of a narrow panel (never more than the usual 1rem), so large text in
    // a small window leaves the rows their width. The same on the tasks below.
    <div className="px-[min(1rem,6.5%)] pb-3 pt-3" data-help="project-milestones">
      {/* Wraps, so a narrow panel puts the sort buttons under the heading, not past its edge. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="pm-h3 font-head text-sm font-semibold text-ink">{say("Milestones")}</h2>
        {showMeta && milestones.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
            {msVisibility.controlShown && (
              <label
                className="flex cursor-pointer items-center gap-1"
                title={say("Show completed milestones")}
              >
                <input
                  type="checkbox"
                  checked={showCompleted}
                  onChange={(e) => setShowCompleted(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>{say("Completed")}</span>
              </label>
            )}
            <SortToggle
              label={say("Manual")}
              sortKey="manual"
              sort={msSort}
              directional={false}
              onSort={toggleMsSort}
            />
            <SortToggle
              label={say("Deadline")}
              sortKey="deadline"
              sort={msSort}
              onSort={toggleMsSort}
            />
            <SortToggle label={say("Name")} sortKey="label" sort={msSort} onSort={toggleMsSort} />
          </div>
        )}
      </div>
      {showMeta && <TrackedLists project={project} lists={tracked} onChanged={refreshMilestones} />}
      <div className="mt-2">
        <MilestoneList
          project={project}
          milestones={displayMilestones}
          tracked={trackedRows}
          onChanged={() => {
            refreshMilestones();
            // A meeting on a milestone's day isn't listed twice, so this may change with it.
            void meetings.refresh();
          }}
          readOnly={!showMeta}
          manualOrder={msSort.key === "manual"}
          hiddenCompleted={msVisibility.hidden}
        />
      </div>
    </div>
  );

  // The project's tasks: the same live list the pinboard's Task list shows, scoped to this project.
  const tasksPanel = (
    <div className="px-[min(1rem,6.5%)] pb-3 pt-3" data-help="project-tasks">
      <h2 className="pm-h3 font-head text-sm font-semibold text-ink">{say("Tasks")}</h2>
      <div className="mt-2">
        <CoreTaskList project={project} onOpenPerson={onOpenPerson} />
      </div>
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="pm-project-head flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-panel px-6 py-3">
        <Button variant="tertiary" onClick={onBack} title={say("Back to Focus")}>
          {say("← Focus")}
        </Button>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="pm-h1 min-w-0 truncate">{projectName(project)}</h1>
            {overview && !archived && <StatusBadge status={overview.status} />}
          </div>
          {(priority || nextStep) && (
            <p className="mt-0.5 flex flex-wrap gap-x-4 text-sm text-ink2">
              {nextStep && (
                <span>
                  {say("Next: {label},", { label: nextStep.label })}{" "}
                  <span className="font-num">
                    {formatDateOnly(nextStep.due_date!.slice(0, 10))}
                  </span>
                </span>
              )}
              {priority && (
                <span className="inline-block first-letter:uppercase">
                  {say("{priority} priority", { priority: importanceWord(priority) })}
                </span>
              )}
            </p>
          )}
          <p className="text-xs text-ink3">
            {archived
              ? sayCount(
                  documents.length,
                  "{n} document · chat scoped to this project · archived",
                  "{n} documents · chat scoped to this project · archived",
                )
              : sayCount(
                  documents.length,
                  "{n} document · chat scoped to this project",
                  "{n} documents · chat scoped to this project",
                )}
          </p>
        </div>
        <Button
          variant="tertiary"
          className="ml-auto shrink-0"
          onClick={() => void toggleArchived()}
          disabled={archiving}
          title={
            archived
              ? say("Put this project back in Focus, the briefing and the Chats list")
              : say(
                  "Move it to Focus's Archive folder: no status or reminders, and it leaves the Chats list",
                )
          }
        >
          {archived ? say("Unarchive") : say("Archive")}
        </Button>
      </header>

      <div className={`flex flex-1 overflow-hidden ${resizing ? "select-none" : ""}`}>
        <main className="flex min-w-0 flex-1 flex-col" data-help="project-chat">
          {chat.error && (
            <Callout variant="strip" size="md">
              {chat.error}
            </Callout>
          )}
          {/* The one-click offers live in the main chat; a project chat says what happened in plain
              words and where to change it, so a failed reply is never a silent one. */}
          {chat.notWorking && (
            <Callout variant="strip" size="md">
              {say(
                "{headline}. {reason}{x}{x2} You can pick another model in Settings > AI & Models.",
                {
                  headline: chat.notWorking.info.headline,
                  reason: chat.notWorking.info.reason,
                  x: chat.notWorking.info.detail ? ` ${chat.notWorking.info.detail}` : "",
                  x2: chat.notWorking.info.reassurance
                    ? ` ${chat.notWorking.info.reassurance}`
                    : "",
                },
              )}
            </Callout>
          )}
          {chat.fallback && (
            <FallbackStrip fallback={chat.fallback} onDismiss={chat.dismissFallback} />
          )}
          <ChatView
            conversationId={chat.convId}
            messages={chat.messages}
            prompts={chat.prompts}
            confidences={chat.confidences}
            providers={chat.providers}
            webNotes={chat.webNotes}
            lookedIn={chat.lookedIn}
            showProvenance={!!localAi?.configured}
            streaming={chat.streaming}
            unsavedReply={chat.unsavedReply}
            streamingThought={chat.streamingThought}
            thoughts={chat.thoughts}
            onLiveFold={chat.noteLiveFold}
            onThoughtFold={chat.noteThoughtFold}
            thoughtFold={chat.thoughtFold}
            onOpenChatCitation={onOpenChatCitation}
          />
          {chat.convId != null && chat.ask && (
            <ChatAccessCard
              key={chat.convId}
              ask={chat.ask}
              onAnswer={(said) => chat.answerAccess(chat.convId!, said)}
            />
          )}
          {idleDate && (
            <div
              className="flex items-center justify-between gap-3 border-t border-border px-4 py-2 text-xs text-ink3"
              data-help="chat-idle-prompt"
            >
              <span>
                {say("This conversation has been idle since {idleDate}. Start a new one?", {
                  idleDate,
                })}
              </span>
              <div className="flex shrink-0 items-center gap-3">
                <Button variant="secondary" size="sm" onClick={chat.newChat}>
                  {say("New chat")}
                </Button>
                <button
                  type="button"
                  onClick={() => chat.setDismissedIdleFor(chat.convId)}
                  title={say("Dismiss")}
                  className="text-ink3 hover:text-ink"
                >
                  {say("Dismiss")}
                </button>
              </div>
            </div>
          )}
          <QueuedMessages
            queued={chat.queue.queued}
            stalled={chat.queue.stalled}
            failedId={chat.queue.failedId}
            onRemove={chat.queue.remove}
            onEdit={chat.queue.edit}
            onHold={chat.queue.hold}
            onResume={chat.queue.resume}
          />
          <Composer
            // Deliberately NOT `chat.sending` — typing ahead is the feature (#152). The composer
            // refuses only when the queue is full, the one case where accepting would drop the text.
            // `sending` drives the WORDING instead: Enter queues rather than sends mid-answer.
            disabled={chat.queue.full}
            busy={chat.sending}
            stalled={chat.queue.stalled}
            onSend={(text, web) => chat.queue.enqueue(text, web)}
            leftTools={
              <>
                <ContextMeter
                  conversationId={chat.convId}
                  refreshKey={chat.messages.length}
                  onUpgrade={onUpgrade}
                />
                <ChatAccessButton
                  conversationId={chat.convId}
                  refreshKey={`${chat.messages.length} ${chat.ask != null}`}
                />
                <ProviderChip status={localAi} />
                <ThinkingToggle status={localAi} />
              </>
            }
            rightTools={
              <RetrievalExplainPanel
                messages={chat.messages}
                project={project}
                conversationId={chat.convId ?? undefined}
              />
            }
          />
        </main>

        {asideCollapsed ? (
          <CollapseTab side="right" onExpand={expandAside} />
        ) : (
          <aside
            ref={asideRef}
            tabIndex={-1}
            style={{ width: asideWidth }}
            className="relative flex shrink-0 flex-col overflow-hidden border-l border-border bg-panel"
            data-help="project-sidebar"
          >
            <div
              onPointerDown={startResize}
              role="separator"
              aria-orientation="vertical"
              aria-label={say("Resize panel")}
              title={say("Drag to resize · drag to the edge to hide")}
              data-help="project-resize"
              className={`absolute left-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_45%,transparent)] ${
                resizing ? "bg-[color-mix(in_oklab,var(--accent)_60%,transparent)]" : ""
              }`}
            />
            {/* With something to show: Milestones, Tasks, People and Meetings (top) + Files (bottom), split
                by a draggable divider (hard-pref ratio). With nothing yet: the (Depth-gated) add
                controls at their natural height, Files filling the rest. An empty half shows only
                where it can be added to (Standard depth and up), so a lower depth doesn't carry a
                bare heading. One tree for both, each part in its own place: a meeting can arrive
                with a sync, and nothing being typed here may be remounted by that. */}
            <div ref={splitRef} className="flex min-h-0 flex-1 flex-col">
              {(hasTopPane || showAddMilestone) && (
                <div
                  style={hasTopPane ? { flexBasis: `${topFrac * 100}%` } : undefined}
                  className={
                    hasTopPane
                      ? "min-h-0 shrink-0 grow-0 overflow-y-auto overflow-x-hidden"
                      : "shrink-0 border-b border-border"
                  }
                  data-help={hasTopPane ? "project-milestones-panel" : undefined}
                >
                  {(hasMilestones || showMeta) && milestonesPanel}
                  {(hasTasks || showMeta) && tasksPanel}
                  {(people.length > 0 || showMeta) && (
                    <ProjectPeoplePanel
                      key={`people:${project}`}
                      project={project}
                      people={people}
                      refresh={refreshPeople}
                      onOpenPerson={onOpenPerson}
                      canChange={showMeta}
                    />
                  )}
                  {entries && <ProjectEntriesPanel key={project} project={project} now={entries} />}
                  {meetings.any && meetings.data && (
                    <ProjectMeetingsPanel
                      ref={meetingsPanelRef}
                      project={project}
                      meetings={meetings.data}
                      refresh={meetings.refresh}
                      onOpen={meetings.setOpen}
                      onEmptied={focusPanel}
                    />
                  )}
                </div>
              )}
              {hasTopPane && (
                <div
                  onPointerDown={startSplit}
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label={say("Resize milestones and tasks against files")}
                  title={say("Drag to resize")}
                  data-help="project-split"
                  className={`h-1.5 shrink-0 cursor-row-resize touch-none border-y border-border transition-colors hover:bg-[color-mix(in_oklab,var(--accent)_45%,transparent)] ${
                    splitting ? "bg-[color-mix(in_oklab,var(--accent)_60%,transparent)]" : ""
                  }`}
                />
              )}
              <div
                className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
                data-help={hasTopPane ? undefined : "project-files"}
              >
                {filesPanel}
              </div>
            </div>
          </aside>
        )}
      </div>
      {opened && openEvent && (
        <MeetingPopup
          event={openEvent}
          anchor={opened.anchor}
          onClose={() => {
            meetings.setOpen(null);
            // Its row may have gone from under the pop-up, and focus would go with it: a suggestion
            // linked from here is further up the list now, and one unlinked is in neither. With the
            // whole panel gone, the side panel is what's left.
            if (opened.from.isConnected) return;
            const list = meetingsPanelRef.current;
            if (list) list.focusMeeting(opened.meeting, opened.after);
            else focusPanel();
          }}
        />
      )}
    </div>
  );
}

/** A compact sort toggle for a panel header: click to sort by this key, click again to reverse.
 *  Shows the active direction (▲/▼) or an idle hint (↕). A non-directional key (e.g. "Manual")
 *  shows no glyph — it just selects that order. Shared by the Files and Milestones panels. */
function SortToggle<K extends string>({
  label,
  sortKey,
  sort,
  directional = true,
  onSort,
}: {
  label: string;
  sortKey: K;
  sort: { key: K; dir: "asc" | "desc" };
  directional?: boolean;
  onSort: (key: K) => void;
}) {
  const active = sort.key === sortKey;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      aria-pressed={active}
      title={
        directional
          ? active && sort.dir === "desc"
            ? say("Sort by {label} (descending)", { label: label.toLowerCase() })
            : say("Sort by {label} (ascending)", { label: label.toLowerCase() })
          : say("Sort {label}", { label: label.toLowerCase() })
      }
      className={`inline-flex items-center gap-0.5 hover:text-ink2 ${active ? "text-ink2" : ""}`}
    >
      {label}
      {directional && (
        <span aria-hidden className="text-[0.5rem] leading-none">
          {active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      )}
    </button>
  );
}
