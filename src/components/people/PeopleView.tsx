// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The People tab (Contacts, PR A): a header with the search box and "+ Add person", filters and the
// list on the left, the person's record on the right. It holds the list, selecting several, Trash and
// its Undo, the record with its editor, label management (a deleted label can be undone) and the
// links to projects, merging, Import… (a vCard file, or Google Contacts in Settings), the export
// dialog, and the timeline: the entry dialog (log, edit) and the question before an entry is deleted
// live here, beside the other dialogs. The meetings owed an answer come in as a prop (App reads them
// once for the Focus panel, the badge and this list) and "Review" hands them back to App, which owns
// the one meeting dialog.
//
// The tab router unmounts a view on every tab switch, so this holds no truth of its own: the list is
// re-read on mount, on a filter, search or sort change, and on `people://changed` (`usePeopleData`).
// What is only ever view state is who is ticked, who is open and what is typed. `reveal` is the
// Calendar's one-shot pattern: Ctrl K and (later) the meeting dialog hand over a person's `uid`, the
// view takes it once, shows everyone and selects them; a uid that names nobody (deleted, merged away,
// in Trash) leaves nothing selected, never an error.

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { openContextMenu, wantsAppMenu } from "../../lib/contextMenu";
import { CONTACT_PROVIDERS, providerNames } from "../../lib/contactsProvider";
import {
  LABEL_ACCOUNTS_UNKNOWN,
  labelGoesWords,
  labelStaysWords,
  labelUndoWords,
  signedOutNotice,
} from "../../lib/contactsWords";
import {
  addInteraction,
  choosePeopleMe,
  createLabel,
  deleteInteraction,
  deleteLabel,
  deletePeopleNow,
  driveStatus,
  oneDriveStatus,
  getPerson,
  keepInTouch,
  labelPeople,
  mergeIdenticalPairs,
  previewLabelChange,
  putOffReaching,
  relatePeople,
  renameLabel,
  restorePeople,
  separatePeople,
  starPeople,
  trashPeople,
  undoDeleteLabel,
  undoMergePeople,
  unlabelPeople,
  updateInteraction,
} from "../../lib/ipc";
import {
  errorWords,
  foldName,
  idsBetween,
  labelCoverage,
  readPeopleSort,
  readStarredFirst,
  SORT_OPTIONS,
  starredFirst,
  youFirst,
  upcomingBirthdays,
  writePeopleSort,
  writeStarredFirst,
} from "../../lib/people";
import { relationFilterName } from "../../lib/relations";
import {
  alsoRenamedWords,
  clashWords,
  listed,
  renameAlsoButton,
  sublabelsMoveUpWords,
} from "../../lib/labelChangeWords";
import { mergesStillOnOffer, offerMerge, withdrawMerge } from "../../lib/mergeOffers";
import {
  chipNames,
  labelRows,
  labelsAbove,
  labelsAddedToo,
  labelsAddedTooFor,
  labelsBelow,
  namedUnder,
  PEOPLE_LISTS,
} from "../../lib/peopleLabels";
import { duplicatesButtonLabel, mergedNotice } from "../../lib/peopleMerge";
import {
  headerExportChoices,
  importSources,
  peopleCount,
  selectionExportChoice,
  type ExportChoice,
  type ImportSource,
} from "../../lib/peopleTransfer";
import { personMenuItems, personMenuLabel } from "../../lib/personMenu";
import { formatDateOnly } from "../../lib/format";
import { everyWords } from "../../lib/inTouch";
import type { SectionId } from "../../lib/personRecord";
import type { PlaceKeys } from "../../lib/showPlace";
import { editEntryDraft, kindNoun, newEntryDraft } from "../../lib/timeline";
import type {
  InteractionKind,
  LabelChangePreview,
  LabelGoogleAccount,
  MergeDone,
  OwedMeeting,
  PeopleFilter,
  PeopleNetwork,
  PeopleSort,
  MergedIn,
  Person,
  PersonLabel,
  PersonRow,
  PersonSource,
  ReachOut,
  TimelineEntry,
  TouchEvery,
} from "../../lib/types";
import { CONNECTOR_ANCHORS } from "../settings/registry";
import { Button, Callout, ConfirmDialog, Input, Popover, Select, Skeleton } from "../ui";
import { ChangesToCheck } from "./ChangesToCheck";
import { DuplicatePeoplePanel } from "./DuplicatePeoplePanel";
import { DeleteThereTick } from "./DeleteThereTick";
import { EntryDialog } from "./EntryDialog";
import { KeepInTouchOfMany } from "./KeepInTouch";
import { OwedList } from "./OwedList";
import { ReachOutList } from "./ReachOutList";
import { ThisIsMe } from "./ThisIsMe";
import { PersonTimeline } from "./PersonTimeline";
import { ExportMenu } from "./ExportMenu";
import { ExportPeopleDialog } from "./ExportPeopleDialog";
import { ImportVcardDialog } from "./ImportVcardDialog";
import { NetworkDialog } from "../imports/NetworkDialog";
import { SnapchatDialog } from "./SnapchatDialog";
import { WrittenToDialog } from "./WrittenToDialog";
import { LabelChipName } from "./LabelChipName";
import { focusLabelRow, labelsDrawnAfter } from "./labelFocus";
import { LabelNameDialog, LabelPicker } from "./LabelPicker";
import { MergePeopleDialog } from "./MergePeopleDialog";
import { MergeWithDialog } from "./MergeWithDialog";
import { PeopleList } from "./PeopleList";
import { BirthdayStrip, FilterRail, NoPersonPane } from "./PeopleSide";
import { PersonEditor } from "./PersonEditor";
import { PersonRecord } from "./PersonRecord";
import { RelationPicker } from "./RelationPicker";
import { SelectionBar } from "./SelectionBar";
import { UndoStrip, useUndoNotices, useUndoShortcut } from "./UndoStrip";
import { gateOf, sendingAddresses, useContactsState } from "./useContactsState";
import { useContactsWrites } from "./useContactsWrites";
import { useLabelFolds } from "./useLabelFolds";
import { useLabelPlaces } from "./useLabelPlaces";
import { usePeopleData } from "./usePeopleData";
import { usePeopleDupes } from "./usePeopleDupes";
import { say, sayCount } from "../../kit/lib/words";

/** How long typing must pause before the search runs. */
const SEARCH_DELAY_MS = 200;
/** How long a plain notice ("2 people came back from Trash.") stays. */
const NOTE_MS = 6_000;
/** How long a merge's Undo stays on offer (spec 4.3); the backend keeps the before-image a little
 *  longer, so a click in the last second still lands. */
const MERGE_UNDO_MS = 30_000;

/** One account's tick in the Trash question. */
const accountKey = (s: PersonSource) => `${s.provider}:${s.account}`;

/** The help beside a "signed out" notice. */
const signedOutHelp = (provider: string) =>
  provider === "icloud"
    ? "settings-apple-contacts"
    : provider === "microsoft"
      ? "settings-outlook-contacts"
      : "connectors-google-multiaccount";

/** Where in Settings a provider's contacts are linked. */
const contactsAnchor = (provider: string) =>
  provider === "icloud"
    ? CONNECTOR_ANCHORS.appleContacts
    : provider === "microsoft"
      ? CONNECTOR_ANCHORS.outlookContacts
      : CONNECTOR_ANCHORS.googleContacts;

interface Props {
  /** A person to show, once: the `uid` and a nonce so the same person can be asked for again. */
  reveal?: { uid: string; nonce: number } | null;
  /** Called once `reveal` is taken, so the owner drops it and a later visit doesn't jump. */
  onRevealTaken?: () => void;
  /** Add a person under this name, from the palette: as `reveal`, taken once. */
  add?: { name: string; nonce: number } | null;
  onAddTaken?: () => void;
  /** Open a project (a record's project chips). Without it the chips are plain text. */
  onOpenProject?: (project: string) => void;
  /** Open a mail in the Mail tab, from a person's timeline. Without it a mail there is only a line. */
  onOpenMail?: (id: number) => void;
  /** Open the map on one of somebody's places. Without it a record has no "Show on map". */
  onShowPlace?: (place: PlaceKeys) => void;
  /** The meetings waiting for an answer: listed at the top of the All view. */
  owed?: readonly OwedMeeting[];
  /** Open the meeting dialog on these meetings (App owns it). */
  onReviewMeetings?: (meetings: OwedMeeting[]) => void;
  /** Who it is time to be in touch with: listed under the meetings. */
  toReach?: readonly ReachOut[];
  /** The user's IANA zone, so a new entry's "today" is theirs. */
  zone?: string | null;
  /** Open Settings at Connectors, on the anchor named (`CONNECTOR_ANCHORS`), with its group unfolded:
   *  where an account Google signed out is reconnected and a new one is linked. Without it the
   *  signed-out notice has no button and Import… offers only the vCard file. */
  onOpenContactsSettings?: (anchor: string) => void;
}

const EMPTY_WORDS: Record<string, string> = {
  Starred: say("Nobody is starred yet."),
  Unlabelled: say("Everyone has a label."),
  Trash: say("Trash is empty."),
  Label: say("Nobody has this label yet."),
  LabelAndBelow: say("Nobody has this label or one under it yet."),
};

export function PeopleView({
  reveal,
  onRevealTaken,
  add,
  onAddTaken,
  onOpenProject,
  onOpenMail,
  onShowPlace,
  owed = [],
  onReviewMeetings,
  toReach = [],
  zone,
  onOpenContactsSettings,
}: Props) {
  const [filter, setFilter] = useState<PeopleFilter>("All");
  // Google Contacts, read once for the whole tab: which accounts are sending (where the Add, import
  // and Trash ticks may go), what waits in "Changes to check" and which account Google signed out.
  const contacts = useContactsState();
  const writes = useContactsWrites();
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PeopleSort>(readPeopleSort);
  const [starsOnTop, setStarsOnTop] = useState(readStarredFirst);
  const data = usePeopleData(filter, query, sort);
  const { reload } = data;
  const dupes = usePeopleDupes();

  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const undo = useUndoNotices();
  useUndoShortcut(undo.undoNewest);
  /** Which notice carries which merge's token, so a dismiss can forget the offer. */
  const mergeNotices = useRef(new Map<number, string>());
  // Coming back to the tab within a merge's 30 seconds: its Undo is still on offer.
  useEffect(() => {
    const ids = mergesStillOnOffer().map((m) => offerMergeUndo(m.token, m.words, m.leftMs));
    return () => ids.forEach((id) => undo.dismiss(id));
    // Once per mount: the offers are read from the module's map as they stand then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ ids: number[]; name: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  // The people a new label goes on: none for one made from the filter list's "Add a label" or from a
  // label's "New sublabel…" (`under`). `initial` is what was typed in a picker's search.
  const [labelling, setLabelling] = useState<{
    ids: number[];
    initial?: string;
    under?: PersonLabel;
  } | null>(null);
  const [renaming, setRenaming] = useState<PersonLabel | null>(null);
  // The label being deleted, and what that does to the labels under it: `null` while PM is reading it
  // (the button waits), "unknown" when it couldn't.
  const [dropping, setDropping] = useState<PersonLabel | null>(null);
  const [dropPreview, setDropPreview] = useState<LabelChangePreview | "unknown" | null>(null);
  const [dropBusy, setDropBusy] = useState(false);
  // The accounts the label being deleted is a group or list in and that keep theirs in sync. It goes from
  // one that is sending and stays in the others, and the confirm says which. `null` while PM is reading
  // them (the button waits, so nobody confirms before they are named), "unknown" when it couldn't.
  const [dropAccounts, setDropAccounts] = useState<LabelGoogleAccount[] | "unknown" | null>(null);
  // P2: the Trash question, with a tick for each account. Only drawn when someone in it is linked to
  // Google or iCloud on a sending account.
  const [trashing, setTrashing] = useState<{
    targets: PersonRow[];
    sources: PersonSource[];
  } | null>(null);
  // The accounts ticked (`provider:address`): none to begin with.
  const [trashTicked, setTrashTicked] = useState<ReadonlySet<string>>(new Set());
  const [editor, setEditor] = useState<{
    person: Person | null;
    section?: SectionId;
    name?: string;
  } | null>(null);
  // Add a person, asked for from the palette: the + Add person dialog, with the name typed there.
  const addNonce = add?.nonce;
  const addRef = useRef({ add, onAddTaken });
  addRef.current = { add, onAddTaken };
  useEffect(() => {
    const { add: asked, onAddTaken: taken } = addRef.current;
    if (!asked) return;
    setEditor({ person: null, name: asked.name });
    taken?.();
  }, [addNonce]);
  // The duplicate review replaces the two panes while it is open; a merge dialog is two ids (the
  // older one stays); "Merge with…" first asks who the other person is.
  const [dupesOpen, setDupesOpen] = useState(false);
  const [merging, setMerging] = useState<{ a: number; b: number } | null>(null);
  const [picking, setPicking] = useState<PersonRow | null>(null);
  // The import dialog (it opens the file picker itself) and the export dialog (the choices of who
  // it covers, fixed when it opens so a list that moves underneath can't change what it writes).
  const [importing, setImporting] = useState(false);
  const [fromExport, setFromExport] = useState<PeopleNetwork | "snapchat" | null>(null);
  const [writtenTo, setWrittenTo] = useState(false);
  const importButton = useRef<HTMLButtonElement>(null);
  const [exporting, setExporting] = useState<ExportChoice[] | null>(null);
  // Whether Google and Microsoft sign-in are set up: the reads started as Import… opens (`readSetUp`).
  const setUp = useRef<Record<"google" | "microsoft", Promise<boolean>> | null>(null);
  // The entry dialog (a new one, or an edit of `entry`) and the question before one is deleted.
  const [logging, setLogging] = useState<{
    person: Pick<PersonRow, "id" | "display_name">;
    entry: TimelineEntry | null;
    kind?: InteractionKind;
  } | null>(null);
  const [deletingEntry, setDeletingEntry] = useState<{
    person: PersonRow;
    entry: TimelineEntry;
  } | null>(null);
  const [entryBusy, setEntryBusy] = useState(false);
  // Moves after every write of this tab's own, so the open record reads again even in a build
  // where the change notice is slow; the notice itself moves `data.changes`.
  const [bump, setBump] = useState(0);
  // Moves when a write that can change an entry on any page of a timeline has FINISHED (a log, an
  // edit, a delete, a merge or its Undo), so the open timeline drops the earlier pages it paged in.
  const [timelineRev, setTimelineRev] = useState(0);
  // A person just added: kept open until the list has caught up and shows them.
  const fresh = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const searching = query.trim() !== "";
  const inTrash = filter === "Trash" && !searching;
  // Starred first is offered where it can change the order: not on Starred (everyone there is) or in
  // Trash. A search answers in its own order, so it waits while one is active, as the sort does.
  const canStarFirst = filter !== "Starred" && filter !== "Trash";
  const starsFirst = starsOnTop && canStarFirst && !searching;
  // The list in the order it is drawn, so arrow keys, Shift ranges, focus after a row goes and the
  // reveal all walk what the person sees.
  const rows = useMemo(
    () => youFirst(starsFirst ? starredFirst(data.rows) : data.rows),
    [starsFirst, data.rows],
  );

  // --- search: as you type, debounced; clearing goes straight back to the filter's list -------------
  useEffect(() => {
    if (typed.trim() === "") {
      setQuery("");
      return;
    }
    const t = window.setTimeout(() => setQuery(typed), SEARCH_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [typed]);

  function chooseFilter(next: PeopleFilter) {
    setFilter(next);
    setTyped("");
    setQuery("");
    setChecked(new Set());
    setProblem(null);
    anchor.current = null;
  }

  function chooseSort(next: PeopleSort) {
    setSort(next);
    writePeopleSort(next);
  }

  function chooseStarredFirst(on: boolean) {
    setStarsOnTop(on);
    writeStarredFirst(on);
  }

  // --- Import…: a vCard file, or Google Contacts in Settings --------------------------------------------
  /** Read as the menu opens, so the answer is there by the click: the Google and Outlook choices land on
   *  the provider's Contacts block when its sign-in is set up (its Link button is there) and on its group
   *  when it isn't (the block has no Link button until then). Unread or unreadable counts as not set up. */
  function readSetUp() {
    if (!onOpenContactsSettings) return;
    const ready = (read: Promise<{ oauth_client_configured: boolean }>) =>
      read.then(
        (s) => s?.oauth_client_configured === true,
        () => false,
      );
    setUp.current = { google: ready(driveStatus()), microsoft: ready(oneDriveStatus()) };
  }

  function importFrom(source: ImportSource) {
    if (source.opens === "file") {
      // The picked item is gone with the menu, so hand focus back to Import… first: the dialog gives
      // focus back to whatever held it when it opened.
      importButton.current?.focus();
      setImporting(true);
      return;
    }
    if (source.opens === "mail") {
      importButton.current?.focus();
      setWrittenTo(true);
      return;
    }
    if (source.opens !== "settings") {
      importButton.current?.focus();
      setFromExport(source.opens);
      return;
    }
    // Apple has no client to set up first: its Contacts block always offers a link.
    if (source.key === "icloud") {
      onOpenContactsSettings?.(CONNECTOR_ANCHORS.appleContacts);
      return;
    }
    const provider = source.key === "microsoft" ? "microsoft" : "google";
    // The read this menu-open started, so a click that beats it waits for that answer rather than
    // guessing from an earlier one.
    void (setUp.current?.[provider] ?? Promise.resolve(false)).then((ready) =>
      onOpenContactsSettings?.(ready ? contactsAnchor(provider) : CONNECTOR_ANCHORS[provider]),
    );
  }

  // --- a notice that goes by itself ------------------------------------------------------------------
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(t);
  }, [note]);

  // --- reveal: take it once, show everyone, select the person if they are there -----------------------
  const [wanted, setWanted] = useState<string | number | null>(null);
  const revealNonce = reveal?.nonce;
  const takenRef = useRef(onRevealTaken);
  takenRef.current = onRevealTaken;
  useEffect(() => {
    if (!reveal) return;
    setFilter("All");
    setTyped("");
    setQuery("");
    setChecked(new Set());
    setWanted(reveal.uid);
    takenRef.current?.();
    // Only a new reveal moves the view: later renders mustn't jump back to it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealNonce]);
  useEffect(() => {
    if (wanted === null || !data.settled || filter !== "All" || searching) return;
    const row = rows.find((r) => (typeof wanted === "number" ? r.id : r.uid) === wanted);
    setWanted(null);
    if (!row) {
      setActiveId(null);
      return;
    }
    setActiveId(row.id);
    anchor.current = row.id;
    setBringUp({ id: row.id });
  }, [wanted, data.settled, filter, searching, rows]);
  // Once they are the open one: a row far down a long list is only then on the page.
  const [bringUp, setBringUp] = useState<{ id: number } | null>(null);
  // The name pressed on a record goes with that record: focus follows to the row of who opened.
  const focusOpened = useRef(false);
  useEffect(() => {
    if (!bringUp) return;
    const at = listRef.current;
    at?.querySelector(`[data-person-id="${bringUp.id}"]`)?.scrollIntoView?.({ block: "nearest" });
    if (!focusOpened.current) return;
    focusOpened.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    at?.querySelector<HTMLElement>(`[data-person-main="${bringUp.id}"]`)?.focus();
  }, [bringUp]);
  /** Open somebody a record names: in the list as it is when they are in it, else among everyone. */
  function openRelated(id: number) {
    focusOpened.current = true;
    if (rows.some((r) => r.id === id)) {
      setActiveId(id);
      anchor.current = id;
      setBringUp({ id });
      return;
    }
    setFilter("All");
    setTyped("");
    setQuery("");
    setChecked(new Set());
    setWanted(id);
  }

  // --- what is ticked or open must still be in the list ------------------------------------------------
  useEffect(() => {
    if (!data.settled) return;
    const ids = new Set(rows.map((r) => r.id));
    setChecked((prev) => {
      const kept = [...prev].filter((id) => ids.has(id));
      return kept.length === prev.size ? prev : new Set(kept);
    });
    if (fresh.current !== null && ids.has(fresh.current)) fresh.current = null;
    // A person just added isn't in a list read before they were: keep them open until it is.
    setActiveId((id) => (id !== null && !ids.has(id) && id !== fresh.current ? null : id));
  }, [rows, data.settled]);

  // --- focus after a row goes: a neighbour, only if focus fell to the page ---------------------------------
  const pendingFocus = useRef<{ id: number; gone: number[] } | null>(null);
  useEffect(() => {
    const p = pendingFocus.current;
    if (!p || p.gone.some((id) => rows.some((r) => r.id === id))) return;
    pendingFocus.current = null;
    const el = document.activeElement;
    if (el && el !== document.body) return;
    listRef.current?.querySelector<HTMLElement>(`[data-person-main="${p.id}"]`)?.focus();
  }, [rows]);

  function planFocus(ids: readonly number[]) {
    const gone = new Set(ids);
    const at = Math.max(...rows.map((r, i) => (gone.has(r.id) ? i : -1)));
    const next =
      rows.slice(at + 1).find((r) => !gone.has(r.id)) ??
      [...rows.slice(0, at)].reverse().find((r) => !gone.has(r.id));
    pendingFocus.current = next ? { id: next.id, gone: [...ids] } : null;
  }

  // --- doing things --------------------------------------------------------------------------------------
  /** One write: any failure is said in words and the list re-read, so it never shows a guess. */
  const run = useCallback(
    async (write: () => Promise<unknown>): Promise<boolean> => {
      setProblem(null);
      try {
        await write();
        return true;
      } catch (err) {
        setProblem(errorWords(err));
        return false;
      } finally {
        reload();
        setBump((n) => n + 1);
      }
    },
    [reload],
  );

  const star = (targets: readonly PersonRow[], starred: boolean) =>
    void run(() =>
      starPeople(
        targets.map((r) => r.id),
        starred,
      ),
    );

  const keepUp = (ids: number[], every: TouchEvery | null) => run(() => keepInTouch(ids, every));

  async function keepUpWithMany(targets: readonly PersonRow[], every: TouchEvery | null) {
    // You are not among them: nobody keeps in touch with themselves.
    const ids = targets.filter((r) => !r.is_me).map((r) => r.id);
    if (!(await keepUp(ids, every))) return;
    const n = ids.length;
    setNote(
      every === null
        ? sayCount(
            n,
            "PM won't ask you to be in touch with 1 person.",
            "PM won't ask you to be in touch with {n} people.",
          )
        : sayCount(
            n,
            "Keep in touch with 1 person: {often}.",
            "Keep in touch with {n} people: {often}.",
            { often: everyWords(every) },
          ),
    );
  }

  /** Later: off the list until the day the backend answers with. */
  async function notNow(person: ReachOut, wait: TouchEvery) {
    let until = "";
    const ok = await run(async () => {
      until = await putOffReaching(person.id, wait);
    });
    if (ok)
      setNote(
        say("PM asks again about {displayName} on {date}.", {
          displayName: person.display_name,
          date: formatDateOnly(until),
        }),
      );
  }

  const setMe = (id: number | null) => void run(() => choosePeopleMe(id));

  const toggleLabel = (ids: number[], labelId: number, on: boolean) =>
    run(() => (on ? labelPeople(ids, labelId) : unlabelPeople(ids, labelId)));

  /** The same from the row menu, which has closed by the time a label under others has brought them too
   *  (the picker says it in place). */
  async function toggleLabelFromMenu(targets: readonly PersonRow[], labelId: number, on: boolean) {
    const { all } = labelCoverage(targets);
    const too = on ? labelsAddedToo(data.labels, labelId).filter((l) => !all.has(l.id)) : [];
    const ok = await toggleLabel(
      targets.map((r) => r.id),
      labelId,
      on,
    );
    if (ok && too.length > 0)
      setNote(say("Also added to {listed}.", { listed: listed(too.map((l) => l.name)) }));
  }

  // --- labels under labels ------------------------------------------------------------------------------
  const folds = useLabelFolds(data.labels);
  const chips = useMemo(() => chipNames(data.labels), [data.labels]);
  const above = useMemo(
    () => new Map(data.labels.map((l) => [l.id, labelsAbove(data.labels, l.id).map((a) => a.id)])),
    [data.labels],
  );
  const linked = contacts.loaded ? contacts.accounts : null;
  const refresh = useCallback(() => {
    reload();
    setBump((n) => n + 1);
  }, [reload]);
  const places = useLabelPlaces({
    labels: data.labels,
    folds,
    linked,
    run,
    refresh,
    note: setNote,
    problem: setProblem,
    offerUndo: (words, takeBack) =>
      void undo.push(words, () => void run(takeBack), undefined, "people-labels"),
  });

  /** Move people to Trash. `googleDelete` names the Google links the user also asked to delete at
   *  Google (P2's tick); with none, a linked person's link stays and PM sends nothing for them while
   *  they are in Trash. */
  async function toTrash(targets: readonly PersonRow[], googleDelete: number[] = []) {
    const ids = targets.map((r) => r.id);
    planFocus(ids);
    const ok = await run(() =>
      googleDelete.length > 0 ? trashPeople(ids, googleDelete) : trashPeople(ids),
    );
    if (!ok) {
      pendingFocus.current = null;
      return;
    }
    setChecked(new Set());
    if (activeId !== null && ids.includes(activeId)) setActiveId(null);
    undo.push(
      ids.length === 1
        ? say("Moved {displayName} to Trash.", { displayName: targets[0].display_name })
        : say("Moved {n} people to Trash.", { n: ids.length }),
      async () => {
        try {
          await restorePeople(ids);
        } catch (err) {
          setProblem(errorWords(err));
        } finally {
          reload();
        }
      },
    );
  }

  /** Trash asks first only when it could also delete something at Google or iCloud: someone in it has
   *  a linked contact on an account PM is sending for. Everyone else goes straight to Trash with its
   *  Undo, as before. A person who can't be read counts as having no such link, so nothing is
   *  ever offered, let alone sent, on a guess. */
  async function askTrash(targets: readonly PersonRow[]) {
    const linked = targets.filter((r) => Object.keys(r.link_states).length > 0);
    if (contacts.sending.length === 0 || linked.length === 0) {
      void toTrash(targets);
      return;
    }
    let sources: PersonSource[];
    try {
      const people = await Promise.all(linked.map((r) => getPerson(r.id)));
      sources = people.flatMap((p) =>
        (p?.sources ?? []).filter(
          (s) => s.state === "linked" && contacts.isSendingFor(s.provider, s.account),
        ),
      );
    } catch {
      sources = [];
    }
    if (sources.length === 0) {
      void toTrash(targets);
      return;
    }
    setTrashTicked(new Set());
    setTrashing({ targets: [...targets], sources });
  }

  async function fromTrash(targets: readonly PersonRow[]) {
    const ids = targets.map((r) => r.id);
    planFocus(ids);
    let n = 0;
    const ok = await run(async () => {
      n = await restorePeople(ids);
    });
    if (!ok) {
      pendingFocus.current = null;
      return;
    }
    setChecked(new Set());
    setNote(
      n === 1
        ? say("1 person came back from Trash.")
        : say("{n} people came back from Trash.", { n }),
    );
  }

  async function confirmDeleteNow() {
    if (!deleting) return;
    setDeleteBusy(true);
    planFocus(deleting.ids);
    const ok = await run(() => deletePeopleNow(deleting.ids));
    setDeleteBusy(false);
    if (!ok) {
      pendingFocus.current = null;
    } else {
      setChecked(new Set());
    }
    setDeleting(null);
  }

  async function nameLabel(ids: number[], name: string, under?: PersonLabel) {
    // Under a label by the menu it was asked for from, or by its name ("Friends/Hiking").
    const named = under ? null : namedUnder(data.labels, name);
    const whole = foldName(under ? `${under.name}/${name}` : (named?.name ?? name));
    const existing = data.labels.find((l) => foldName(l.name) === whole);
    // A label made from the filter list has nobody to go on, so one that already exists is a
    // mistake to say, not a label to quietly reuse.
    if (ids.length === 0 && existing) throw say("You already have a label with that name.");
    try {
      const id = existing?.id ?? (await (under ? createLabel(name, under.id) : createLabel(name)));
      if (ids.length > 0) await labelPeople(ids, id);
      const parent = under ?? named?.parent;
      if (parent && !existing) places.unfoldTo(parent);
    } finally {
      refresh();
    }
  }

  /** What renaming a label would rename besides it. Rejects with the name that is taken, if one is. */
  async function checkRename(label: PersonLabel, name: string) {
    const preview = await previewLabelChange(label.id, { kind: "rename", name });
    if (preview.clash !== null) throw clashWords(preview.clash);
    const words = alsoRenamedWords(preview, linked);
    return words.length > 0 ? { words, button: renameAlsoButton(preview, linked) } : null;
  }

  async function renameTo(label: PersonLabel, name: string) {
    const parent = label.parent_id === null ? goesUnder(name, label) : null;
    setProblem(null);
    try {
      await renameLabel(label.id, name);
      if (parent) places.wentUnder(parent);
    } finally {
      refresh();
    }
  }

  /** The label a name with a "/" in it, typed at the top, puts this one (or a new one) under. */
  function goesUnder(name: string, renamed?: PersonLabel): PersonLabel | null {
    const parent = namedUnder(data.labels, name)?.parent;
    if (!parent || parent.id === renamed?.id) return null;
    // Its own name typed again, or one that is there already, moves nothing; nor can it go under a label
    // below it.
    if (data.labels.some((l) => foldName(l.name) === foldName(name))) return null;
    if (renamed && labelsBelow(data.labels, renamed.id).has(parent.id)) return null;
    return parent;
  }

  /** The same in words, under the name box. */
  function goesUnderWords(name: string, renamed?: PersonLabel): string | null {
    const parent = goesUnder(name, renamed);
    return parent && say("It goes under {name}.", { name: parent.name });
  }

  /** The same for a new label, with the labels its people are added to with it. */
  function newLabelWords(ids: readonly number[], name: string): string | null {
    const too = ids.length > 0 ? labelsAddedTooFor(data.labels, name).map((l) => l.name) : [];
    const also =
      too.length > 0 &&
      sayCount(ids.length, "They are added to {too} too.", "They are all added to {too} too.", {
        too: listed(too),
      });
    return [goesUnderWords(name), also].filter(Boolean).join(" ") || null;
  }

  // Which accounts a label about to be deleted lives in, read as the question opens.
  const droppingId = dropping?.id ?? null;
  useEffect(() => {
    setDropAccounts(null);
    setDropPreview(null);
    if (droppingId === null) return;
    let live = true;
    writes
      .labelAccounts(droppingId)
      .then((list) => live && setDropAccounts(Array.isArray(list) ? list : "unknown"))
      .catch(() => live && setDropAccounts("unknown"));
    previewLabelChange(droppingId, { kind: "delete" })
      .then((p) => live && setDropPreview(p))
      .catch(() => live && setDropPreview("unknown"));
    return () => {
      live = false;
    };
  }, [droppingId, writes]);

  const droppedFrom = Array.isArray(dropAccounts) ? dropAccounts : [];
  const goesFrom = droppedFrom.filter((a) => a.sending).length;
  // What becomes of the labels under it. Unread, only that they move up is known.
  const dropParent = data.labels.find((l) => l.id === dropping?.parent_id)?.name ?? null;
  const sublabels = data.labels.filter((l) => l.parent_id === droppingId).length;
  const movesUp = dropPreview
    ? sublabelsMoveUpWords(
        dropPreview === "unknown"
          ? { name: null, labels: 0, sublabels, staying: 0, accounts: [], clash: null }
          : dropPreview,
        dropParent,
        linked,
      )
    : [];

  /** Delete a label after the person said yes. The backend holds what it was (who carried it, Trash
   *  included, and its Google group or iCloud list) for Undo, which puts it back as it was, and calls off
   *  the group's delete where that hasn't gone yet (`contacts_sync/label_undo.rs`). */
  async function confirmDeleteLabel() {
    if (!dropping) return;
    const label = dropping;
    const after = labelsDrawnAfter(railRef.current, label.id);
    setDropBusy(true);
    setProblem(null);
    try {
      const token = await deleteLabel(label.id);
      labelGone.current = { id: label.id, after };
      // The filter it was showing is gone with it.
      if (typeof filter === "object" && "Label" in filter && filter.Label === label.id)
        chooseFilter("All");
      const deleted = say("Deleted the label {name}.", { name: label.name });
      if (!token) {
        setNote(deleted);
        return;
      }
      undo.push(deleted, async () => {
        try {
          await undoDeleteLabel(token);
        } catch (err) {
          setProblem(errorWords(err));
        } finally {
          reload();
          setBump((n) => n + 1);
        }
      });
    } catch (err) {
      setProblem(errorWords(err));
    } finally {
      setDropBusy(false);
      setDropping(null);
      reload();
      setBump((n) => n + 1);
    }
  }

  // The deleted label's row has gone, and the focus its question gave back went with it: on to the next
  // label. Only if focus did fall to the page.
  const railRef = useRef<HTMLElement>(null);
  const labelGone = useRef<{ id: number; after: number[] } | null>(null);
  useEffect(() => {
    const gone = labelGone.current;
    if (!gone || dropping !== null || data.labels.some((l) => l.id === gone.id)) return;
    labelGone.current = null;
    const at = document.activeElement;
    if (!at || at === document.body) focusLabelRow(railRef.current, gone.after);
  }, [data.labels, dropping]);

  // --- merging -----------------------------------------------------------------------------------------------
  /** A merge went through: close what led to it, show the survivor (the folded row unmounts, so
   *  focus goes to them once the list has caught up), and offer Undo for 30 seconds. */
  function afterMerge(done: MergeDone, folded: number[]) {
    setMerging(null);
    setPicking(null);
    setChecked(new Set());
    setProblem(null);
    if (done.merged > 0) {
      pendingFocus.current = { id: done.survivor, gone: folded };
      anchor.current = done.survivor;
      setActiveId(done.survivor);
    }
    reload();
    dupes.reload();
    setBump((n) => n + 1);
    setTimelineRev((n) => n + 1);
    const words = mergedNotice(done);
    const token = done.undo;
    if (!token) {
      setNote(words);
      return;
    }
    offerMerge(token, words, MERGE_UNDO_MS);
    offerMergeUndo(token, words, MERGE_UNDO_MS);
  }

  /** The merge's notice, with an Undo that takes the merge back and forgets the offer. Returns the
   *  notice's id. */
  function offerMergeUndo(token: string, words: string, ttlMs: number): number {
    const id = undo.push(
      words,
      async () => {
        withdrawMerge(token);
        try {
          await undoMergePeople(token);
        } catch (err) {
          setProblem(errorWords(err));
        } finally {
          reload();
          dupes.reload();
          setBump((n) => n + 1);
          setTimelineRev((n) => n + 1);
        }
      },
      ttlMs,
      "people-merge",
    );
    mergeNotices.current.set(id, token);
    return id;
  }

  /** Two merged people are two again. No merge's Undo is offered any more: the backend would refuse it. */
  async function separate(person: Person, merge: MergedIn) {
    setProblem(null);
    try {
      await separatePeople(person.id, merge.id);
      for (const id of [...mergeNotices.current.keys()]) dismissNotice(id);
      // The button that was pressed is gone.
      pendingFocus.current = { id: person.id, gone: [] };
      setNote(
        merge.name === person.display_name
          ? say("{name} is two people again.", { name: merge.name })
          : say("{displayName} and {name} are two people again.", {
              displayName: person.display_name,
              name: merge.name,
            }),
      );
    } catch (err) {
      setProblem(errorWords(err));
    } finally {
      reload();
      dupes.reload();
      setBump((n) => n + 1);
      setTimelineRev((n) => n + 1);
    }
  }

  /** A dismissed merge notice is a merge nobody wants to undo: it is not offered again. */
  function dismissNotice(id: number) {
    const token = mergeNotices.current.get(id);
    if (token) withdrawMerge(token);
    mergeNotices.current.delete(id);
    undo.dismiss(id);
  }

  /** "Merge these N": the backend judges every pair again and merges only those that lose nothing. */
  async function mergeIdentical(pairs: [number, number][]) {
    const done = await mergeIdenticalPairs(pairs);
    if (done.merged === 0) {
      setNote(say("Those pairs have changed since PM looked, so nothing was merged."));
      dupes.reload();
      return;
    }
    afterMerge(done, []);
  }

  // --- the editor ----------------------------------------------------------------------------------------------
  function saved(id: number, created: boolean, notice?: string) {
    setEditor(null);
    if (notice) setNote(notice);
    if (created) {
      // Show everyone and select the new person, who may not be in the list as last read.
      fresh.current = id;
      setFilter("All");
      setTyped("");
      setQuery("");
      setChecked(new Set());
      setProblem(null);
      anchor.current = id;
      setActiveId(id);
    }
    reload();
    setBump((n) => n + 1);
  }

  async function editRow(row: PersonRow) {
    try {
      setEditor({ person: await getPerson(row.id) });
    } catch (err) {
      setProblem(errorWords(err));
    }
  }

  // --- the timeline ------------------------------------------------------------------------------------------
  /** Log or change an entry for the person the dialog was opened on. Throws what the backend refuses
   *  with, which the dialog says in words and stays open for; the list and the record read again
   *  whether it worked or not, so neither shows a guess. */
  async function saveEntry(
    person: Pick<PersonRow, "id">,
    entry: TimelineEntry | null,
    v: Parameters<typeof newEntryDraft>[1],
  ) {
    try {
      if (entry) await updateInteraction(entry.id, editEntryDraft(entry, person.id, v));
      else await addInteraction(newEntryDraft([person.id], v));
    } finally {
      reload();
      setBump((n) => n + 1);
      setTimelineRev((n) => n + 1);
    }
  }

  async function confirmDeleteEntry() {
    if (!deletingEntry) return;
    setEntryBusy(true);
    await run(() => deleteInteraction(deletingEntry.entry.id));
    setTimelineRev((n) => n + 1);
    setEntryBusy(false);
    setDeletingEntry(null);
  }

  // --- Copy as table -----------------------------------------------------------------------------------------
  function copiedTable(people: number) {
    setProblem(null);
    setNote(say("Copied {people} as a table.", { people: peopleCount(people) }));
  }

  function tableNotCopied() {
    setNote(null);
    setProblem(say("PM couldn't copy the table. Nothing was copied."));
  }

  // --- selecting ---------------------------------------------------------------------------------------------
  function extendTo(id: number, from: number | null) {
    const span = idsBetween(rows, from, id);
    setChecked((prev) => new Set([...prev, ...span]));
  }

  function toggle(row: PersonRow, shift: boolean) {
    if (shift && anchor.current !== null) {
      extendTo(row.id, anchor.current);
      return;
    }
    anchor.current = row.id;
    setChecked((prev) => {
      const next = new Set(prev);
      if (!next.delete(row.id)) next.add(row.id);
      return next;
    });
  }

  function open(row: PersonRow, e: MouseEvent) {
    if (e.shiftKey) {
      extendTo(row.id, anchor.current ?? activeId);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      toggle(row, false);
      return;
    }
    anchor.current = row.id;
    setActiveId(row.id);
  }

  const selected = useMemo(() => rows.filter((r) => checked.has(r.id)), [rows, checked]);
  const allTicked = rows.length > 0 && selected.length === rows.length;

  /** The header's box: tick everyone the list shows (a filter's people, a label's, a search's at most
   *  200, or Trash), or clear them all when they already are. The anchor stays where it was. */
  function tickAll() {
    setChecked(allTicked ? new Set() : new Set(rows.map((r) => r.id)));
  }

  /** Who a row's action reaches: the whole selection when the row is part of one, else the row. */
  const targetsOf = (row: PersonRow): PersonRow[] =>
    checked.has(row.id) && selected.length > 1 ? selected : [row];

  function rowMenu(e: MouseEvent, row: PersonRow) {
    if (!wantsAppMenu(e)) return;
    const targets = targetsOf(row);
    const ids = targets.map((r) => r.id);
    const { all } = labelCoverage(targets);
    openContextMenu(
      e,
      personMenuLabel(row.display_name, targets.length),
      personMenuItems(
        {
          count: targets.length,
          trashed: targets.every((r) => r.trashed_at !== null),
          allStarred: targets.every((r) => r.starred),
          isMe: row.is_me === true,
          // In the sidebar's order, by the names their chips have.
          labels: labelRows(data.labels).map(({ label: l }) => ({
            id: l.id,
            name: chips.get(l.id) ?? l.name,
          })),
          carriedByAll: all,
          // Only where the selection bar, which carries Export…, is showing these people.
          canExport: checked.has(row.id),
        },
        {
          open: () => {
            anchor.current = row.id;
            setActiveId(row.id);
          },
          edit: () => {
            anchor.current = row.id;
            setActiveId(row.id);
            void editRow(row);
          },
          star: (starred) => star(targets, starred),
          toggleLabel: (labelId, on) => void toggleLabelFromMenu(targets, labelId, on),
          newLabel: () => setLabelling({ ids }),
          trash: () => void askTrash(targets),
          restore: () => void fromTrash(targets),
          askDeleteNow: () =>
            setDeleting({
              ids,
              name:
                targets.length === 1
                  ? targets[0].display_name
                  : say("{n} people", { n: ids.length }),
            }),
          merge: () => {
            if (targets.length === 2) setMerging({ a: targets[0].id, b: targets[1].id });
            else setPicking(row);
          },
          exportThem: () => setExporting([selectionExportChoice(ids)]),
          setMe: (on) => setMe(on ? row.id : null),
          logMeeting: () => {
            anchor.current = row.id;
            setActiveId(row.id);
            setLogging({ person: row, entry: null });
          },
        },
      ),
      { withFallback: true },
    );
  }

  // --- what the list says ----------------------------------------------------------------------------------
  const birthdays = useMemo(
    () => (filter === "All" && !searching ? upcomingBirthdays(rows, new Date()) : []),
    [filter, searching, rows],
  );
  const active = rows.find((r) => r.id === activeId) ?? null;
  // Only when there is something to look at: a background result nobody can see is not a result.
  // The accounts the Trash question has a tick for, each once, Google's first.
  const trashAccounts = [
    ...new Map((trashing?.sources ?? []).map((s) => [accountKey(s), s])).values(),
  ].sort((a, b) => accountKey(a).localeCompare(accountKey(b)));
  const dupesButton = duplicatesButtonLabel(dupes.report);
  const showDupes = dupesOpen && (dupesButton !== null || dupes.report !== null);
  const labelFilter = typeof filter === "object" && "Label" in filter ? filter.Label : null;
  const relationFilter =
    typeof filter === "object" && "Relations" in filter ? filter.Relations : null;
  const shownLabel = data.labels.find((l) => l.id === labelFilter);
  // A label's view shows the people of the labels under it too, and its words say so when it has some.
  const shownHasBelow =
    shownLabel !== undefined && data.labels.some((l) => l.parent_id === shownLabel.id);
  const filterName = relationFilter
    ? relationFilterName(relationFilter)
    : typeof filter === "object"
      ? (shownLabel?.name ?? say("Label"))
      : PEOPLE_LISTS[filter];
  const sources = importSources({
    googleLinked: contacts.accounts.some((a) => a.provider === "google"),
    appleLinked: contacts.accounts.some((a) => a.provider === "icloud"),
    outlookLinked: contacts.accounts.some((a) => a.provider === "microsoft"),
    canOpenSettings: onOpenContactsSettings !== undefined,
  });
  // The "or link an account" clause follows the Import… menu: only where Settings can be opened, and
  // not once an account is linked (an empty list then is a sync still to land, not a link to make).
  const offersLink =
    sources.some((s) => s.opens === "settings") &&
    contacts.loaded &&
    contacts.accounts.length === 0;
  const emptyWords = searching
    ? say("Nobody matches “{query}”.", { query: query.trim() })
    : filter === "All"
      ? offersLink
        ? say(
            "Nobody here yet. Add someone, import a vCard file from your phone or iCloud, or link Google, Apple or Outlook Contacts in Settings.",
          )
        : say("Nobody here yet. Add someone, or import a vCard file from your phone or iCloud.")
      : relationFilter
        ? say("Nobody is that to you now.")
        : EMPTY_WORDS[
            typeof filter !== "object" ? filter : shownHasBelow ? "LabelAndBelow" : "Label"
          ];

  // What just happened, or went wrong. Above the list; above the duplicate review while that stands
  // in the panes' place, since the header's buttons stay usable there.
  const notices = (
    <>
      {note && (
        <Callout tone="info" variant="strip" size="sm" body="ink" live>
          {note}
        </Callout>
      )}
      {(problem || (data.failed && !data.loading)) && (
        <Callout tone="danger" variant="strip" size="sm">
          <span>{problem ?? say("PM couldn't read your people just now.")}</span>{" "}
          {problem ? (
            // A failed write isn't repeated for you: the list is already re-read, so the
            // message only needs to go away.
            <Button variant="tertiary" size="xs" onClick={() => setProblem(null)}>
              {say("Dismiss")}
            </Button>
          ) : (
            <Button variant="tertiary" size="xs" onClick={reload}>
              {say("Try again")}
            </Button>
          )}
        </Callout>
      )}
    </>
  );

  const exportProps = {
    sendsTo: CONTACT_PROVIDERS.filter((p) => sendingAddresses(contacts, p).length > 0),
    onClose: () => setFromExport(null),
    onReview: () => {
      dupes.reload();
      setDupesOpen(true);
    },
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="pm-people-head flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3">
        <div>
          <h1 className="pm-h1 pm-people-title">{say("People")}</h1>
          <p className="text-xs text-ink3">
            {data.loading
              ? say("Reading your people…")
              : searching
                ? sayCount(rows.length, "{n} person found", "{n} people found")
                : sayCount(rows.length, "{n} person", "{n} people")}
          </p>
        </div>
        <div className="flex w-full max-w-2xl flex-wrap items-center gap-2">
          <div className="min-w-[12rem] flex-1" data-help="people-list">
            <Input
              ref={searchBox}
              type="search"
              aria-label={say("Search people")}
              placeholder={say("Search names, emails, companies, phone numbers")}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </div>
          <Button
            variant="primary"
            size="md"
            className="shrink-0"
            data-help="people-editor"
            onClick={() => setEditor({ person: null })}
          >
            {say("+ Add person")}
          </Button>
          {/* Inline, not portalled: the panel follows the button in the tab order, so the keyboard
              reaches it with Tab. Right-aligned, so it never runs off the window's edge. */}
          <Popover
            align="right"
            ariaLabel={say("Import people")}
            rootClassName="shrink-0"
            onOpenChange={(open) => {
              if (open) readSetUp();
            }}
            trigger={({ open, toggle }) => (
              <Button
                variant="secondary"
                size="md"
                ref={importButton}
                data-help="people-import"
                aria-haspopup="true"
                aria-expanded={open}
                onClick={toggle}
              >
                {say("Import…")}
              </Button>
            )}
          >
            {({ close }) => (
              <div className="flex flex-col" data-help="people-import">
                {sources.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    className="rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-sm text-ink2 hover:bg-surface hover:text-ink"
                    onClick={() => {
                      close();
                      importFrom(s);
                    }}
                  >
                    <span className="block">{s.label}</span>
                    {/* The space keeps the two lines apart in the button's accessible name. */}
                    {s.hint && (
                      <>
                        {" "}
                        <span className="block text-xs text-ink3">{s.hint}</span>
                      </>
                    )}
                  </button>
                ))}
              </div>
            )}
          </Popover>
          {/* Nothing in Trash is exported, so its view has no Export…; every other view offers
              everyone, and a label's view offers that label's people first. */}
          {!inTrash && (
            <ExportMenu
              size="md"
              // Those ticked, else what the list shows now. A list still loading or failed isn't
              // "what it shows".
              ids={
                selected.length > 0
                  ? selected.map((r) => r.id)
                  : data.settled && !data.failed
                    ? rows.map((r) => r.id)
                    : []
              }
              unready={data.failed ? "failed" : data.settled ? undefined : "reading"}
              ticked={selected.length > 0}
              onVcard={() =>
                setExporting(
                  headerExportChoices(
                    filter,
                    shownLabel ? { name: shownLabel.name, hasBelow: shownHasBelow } : null,
                    // A list still loading or failed shows no rows, which is not "nobody": the dialog
                    // counts it itself then, as it does for a search.
                    { count: rows.length, searching: searching || !data.settled || data.failed },
                  ),
                )
              }
              onCopied={copiedTable}
              onFailed={tableNotCopied}
            />
          )}
          {dupesButton && (
            <Button
              variant="secondary"
              size="md"
              className="shrink-0"
              data-help="people-duplicates"
              aria-pressed={dupesOpen}
              onClick={() => setDupesOpen((open) => !open)}
            >
              {dupesButton}
            </Button>
          )}
        </div>
      </header>

      {showDupes && notices}
      {showDupes && (
        <DuplicatePeoplePanel
          report={dupes.report}
          onMerge={(a, b) => setMerging({ a, b })}
          onMergeIdentical={mergeIdentical}
          onChanged={dupes.reload}
          onClose={() => setDupesOpen(false)}
        />
      )}
      <div className={showDupes ? "hidden" : "flex min-h-0 flex-1"}>
        {/* Wide enough for the folds and the steps in, whether or not a label is under another: a width
            that came and went with the first of them would move the whole page. */}
        <aside
          ref={railRef}
          aria-label={say("Lists and labels")}
          className="pm-people-pane flex w-56 shrink-0 flex-col overflow-y-auto border-r border-border"
        >
          <FilterRail
            filter={filter}
            labels={data.labels}
            relations={data.relations}
            folds={folds}
            actions={{
              newSublabel: (under) => setLabelling({ ids: [], under }),
              rename: setRenaming,
              putUnder: places.putUnder,
              drop: places.drop,
              setInherit: places.setInherit,
              askDelete: setDropping,
            }}
            onChange={chooseFilter}
            onNewLabel={() => setLabelling({ ids: [] })}
          />
        </aside>

        <section
          aria-label={searching ? say("Search results") : filterName}
          className="pm-people-pane flex min-h-0 min-w-0 flex-1 basis-0 flex-col border-r border-border"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
            <div className="flex min-w-0 flex-1 basis-20 items-center gap-3">
              {/* In the rows' tick-box column. With nothing to tick it keeps its place, so the
                  heading doesn't jump each time a filter's list loads. */}
              {!data.loading && rows.length > 0 ? (
                <input
                  type="checkbox"
                  data-help="people-list"
                  aria-label={say("Select all {n}", { n: rows.length })}
                  title={say("Select all {n}", { n: rows.length })}
                  checked={allTicked}
                  ref={(el) => {
                    if (el) el.indeterminate = selected.length > 0 && !allTicked;
                  }}
                  onChange={tickAll}
                  className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--accent)]"
                />
              ) : (
                <span aria-hidden className="h-5 w-5 shrink-0" />
              )}
              {/* A label goes by its chip's name: a whole path is cut short before the part that says
                  which label it is. */}
              <h2
                title={shownLabel && !searching ? shownLabel.name : undefined}
                className="relative flex min-w-0 font-head text-sm font-semibold text-ink"
              >
                {shownLabel && !searching ? (
                  <LabelChipName label={shownLabel} names={chips} />
                ) : (
                  <span className="min-w-0 truncate">
                    {searching ? say("Results for “{query}”", { query: query.trim() }) : filterName}
                  </span>
                )}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {canStarFirst && (
                <label
                  data-help="people-list"
                  className="flex items-center gap-1.5 text-xs text-ink3"
                >
                  <input
                    type="checkbox"
                    checked={starsOnTop}
                    disabled={searching}
                    onChange={(e) => chooseStarredFirst(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  {say("Starred first")}
                </label>
              )}
              <label className="flex items-center gap-2 text-xs text-ink3">
                {say("Sort by")}
                <Select
                  compact
                  data-help="people-list"
                  value={sort}
                  disabled={searching}
                  onChange={(e) => chooseSort(e.target.value as PeopleSort)}
                >
                  {SORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
          </div>

          {inTrash && (
            <p
              data-help="people-trash"
              className="border-b border-border px-4 py-2 text-xs text-ink3"
            >
              {say("People in Trash are deleted for good after 30 days.")}
            </p>
          )}
          {!showDupes && notices}

          {/* A provider signed PM out of Contacts for an account: syncing waits, nothing in PM changes. */}
          {contacts.statuses
            .filter((s) => s.signed_out)
            .map((s) => (
              <Callout
                key={`${s.provider}:${s.account}`}
                tone="warning"
                variant="strip"
                size="sm"
                body="ink"
              >
                <span data-help={signedOutHelp(s.provider)}>
                  {signedOutNotice(s.account, s.provider)}
                </span>{" "}
                {onOpenContactsSettings && (
                  <Button
                    variant="tertiary"
                    size="xs"
                    onClick={() => onOpenContactsSettings(contactsAnchor(s.provider))}
                  >
                    {say("Open Contacts in Settings")}
                  </Button>
                )}
              </Callout>
            ))}
          <ChangesToCheck
            changes={contacts.changes}
            gateFor={(provider, acct) => gateOf(contacts, provider, acct)}
            showPerson
            onAnswered={() => {
              contacts.reload();
              reload();
              dupes.reload();
              setBump((n) => n + 1);
            }}
            className="max-h-72 overflow-y-auto border-b border-border px-4 py-3"
          />

          {selected.length > 0 && (
            <SelectionBar count={selected.length} onClear={() => setChecked(new Set())}>
              {inTrash ? (
                <>
                  <Button variant="secondary" size="xs" onClick={() => void fromTrash(selected)}>
                    {say("Restore")}
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    onClick={() =>
                      setDeleting({
                        ids: selected.map((r) => r.id),
                        name:
                          selected.length === 1
                            ? selected[0].display_name
                            : say("{n} people", { n: selected.length }),
                      })
                    }
                  >
                    {say("Delete now…")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => star(selected, !selected.every((r) => r.starred))}
                  >
                    {selected.every((r) => r.starred) ? say("Unstar") : say("Star")}
                  </Button>
                  <LabelPicker
                    escapeClipping
                    labels={data.labels}
                    targets={selected}
                    onToggle={(labelId, on) =>
                      void toggleLabel(
                        selected.map((r) => r.id),
                        labelId,
                        on,
                      )
                    }
                    onNew={(initial) => setLabelling({ ids: selected.map((r) => r.id), initial })}
                  />
                  {/* You have no relation to yourself. */}
                  {selected.some((r) => !r.is_me) && (
                    <RelationPicker
                      buttonLabel={say("Relation")}
                      targets={selected.filter((r) => !r.is_me).map((r) => r.relations ?? [])}
                      onToggle={(value, on) =>
                        void run(() =>
                          relatePeople(
                            selected.map((r) => r.id),
                            value,
                            on,
                          ),
                        )
                      }
                    />
                  )}
                  {selected.some((r) => !r.is_me) && (
                    <KeepInTouchOfMany onChoose={(every) => void keepUpWithMany(selected, every)} />
                  )}
                  {selected.length === 2 && (
                    <Button
                      variant="secondary"
                      size="xs"
                      data-help="people-merge"
                      onClick={() => setMerging({ a: selected[0].id, b: selected[1].id })}
                    >
                      {say("Merge…")}
                    </Button>
                  )}
                  <ExportMenu
                    size="xs"
                    ids={selected.map((r) => r.id)}
                    ticked
                    onVcard={() => setExporting([selectionExportChoice(selected.map((r) => r.id))])}
                    onCopied={copiedTable}
                    onFailed={tableNotCopied}
                  />
                  <Button variant="danger" size="xs" onClick={() => void askTrash(selected)}>
                    {say("Move to Trash")}
                  </Button>
                </>
              )}
            </SelectionBar>
          )}

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
            {data.loading ? (
              <div
                className="flex flex-col gap-3 p-4"
                role="status"
                aria-label={say("Reading your people")}
              >
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-9" />
                ))}
              </div>
            ) : rows.length === 0 && !data.failed ? (
              <>
                {/* A new user has no people and every guest unknown: the likeliest owed meetings. */}
                {filter === "All" && !searching && onReviewMeetings && (
                  <OwedList meetings={owed} onReview={onReviewMeetings} />
                )}
                <p className="px-4 py-8 text-center text-sm text-ink3">{emptyWords}</p>
              </>
            ) : (
              <>
                {filter === "All" && !searching && (
                  <ThisIsMe
                    version={data.changes + bump}
                    onChoose={setMe}
                    run={(write) => void run(write)}
                    onGone={() => searchBox.current?.focus()}
                  />
                )}
                {filter === "All" && !searching && onReviewMeetings && (
                  <OwedList meetings={owed} onReview={onReviewMeetings} />
                )}
                {filter === "All" && !searching && (
                  <ReachOutList
                    people={toReach}
                    today={new Date()}
                    onOpen={(p) => openRelated(p.id)}
                    onLog={(p) => setLogging({ person: p, entry: null, kind: "message" })}
                    onLater={(p, wait) => void notNow(p, wait)}
                  />
                )}
                <BirthdayStrip
                  birthdays={birthdays}
                  onOpen={(row) => {
                    anchor.current = row.id;
                    setActiveId(row.id);
                  }}
                />
                <PeopleList
                  rows={rows}
                  chipNames={chips}
                  labelsAbove={above}
                  checked={checked}
                  activeId={activeId}
                  inTrash={inTrash}
                  onOpen={open}
                  onToggle={toggle}
                  onStar={(row) => star([row], !row.starred)}
                  onRestore={(row) => void fromTrash([row])}
                  onMenu={rowMenu}
                />
              </>
            )}
          </div>
        </section>

        <div className="pm-people-pane min-h-0 min-w-0 flex-[1.2] basis-0 overflow-y-auto">
          {active ? (
            <PersonRecord
              key={active.id}
              row={active}
              version={data.changes + bump}
              labels={data.labels}
              run={run}
              onEdit={(person, section) => setEditor({ person, section })}
              onStar={(starred) => star([active], starred)}
              onToggleLabel={(labelId, on) => void toggleLabel([active.id], labelId, on)}
              onNewLabel={(initial) => setLabelling({ ids: [active.id], initial })}
              onOpenProject={onOpenProject}
              onShowPlace={onShowPlace}
              onOpenPerson={openRelated}
              onLogMeeting={() => setLogging({ person: active, entry: null })}
              onSetMe={(on) => setMe(on ? active.id : null)}
              onSeparate={separate}
              contacts={contacts}
              timeline={(person, today) => (
                <PersonTimeline
                  person={person}
                  trashed={person.trashed_at !== null}
                  today={today}
                  rev={timelineRev}
                  onLog={() => setLogging({ person: active, entry: null })}
                  onEdit={(entry) => setLogging({ person: active, entry })}
                  onDelete={(entry) => setDeletingEntry({ person: active, entry })}
                  onKeepInTouch={(every) => void keepUp([active.id], every)}
                  onOpenMail={onOpenMail}
                />
              )}
            />
          ) : (
            <NoPersonPane />
          )}
        </div>
      </div>

      {/* Dialogs and the strip sit here, beside the list and never inside it: a right-click in a
          dialog must not reach the list's menu handler. */}
      {labelling && (
        <LabelNameDialog
          count={labelling.ids.length}
          initial={labelling.initial}
          under={labelling.under}
          hint={labelling.under ? undefined : (name) => newLabelWords(labelling.ids, name)}
          onSubmit={(name) => nameLabel(labelling.ids, name, labelling.under)}
          onClose={() => setLabelling(null)}
        />
      )}
      {renaming && (
        <LabelNameDialog
          count={0}
          renaming={renaming.short}
          hint={renaming.parent_id === null ? (name) => goesUnderWords(name, renaming) : undefined}
          check={(name) => checkRename(renaming, name)}
          onSubmit={(name) => renameTo(renaming, name)}
          onClose={() => setRenaming(null)}
        />
      )}
      {places.dialogs}
      <ConfirmDialog
        open={dropping !== null}
        title={
          dropping
            ? say("Delete the label {name}?", { name: dropping.name })
            : say("Delete the label?")
        }
        confirmLabel={say("Delete label")}
        danger
        busy={dropBusy}
        confirmDisabled={dropAccounts === null || dropPreview === null}
        initialFocus="cancel"
        helpId="people-labels"
        onConfirm={() => void confirmDeleteLabel()}
        onClose={() => setDropping(null)}
      >
        <p className="mt-2 text-sm text-ink2">
          {/* Those on the label itself: whoever is only on one under it loses nothing. */}
          {!dropping?.own
            ? say("Nobody is deleted with it, and you can undo this right after.")
            : sayCount(
                dropping.own,
                "Nobody is deleted with it: the 1 person who has it loses the label and stays in PM, and you can undo this right after.",
                "Nobody is deleted with it: the {n} people who have it lose the label and stay in PM, and you can undo this right after.",
              )}
        </p>
        {movesUp.length > 0 && <p className="mt-2 text-sm text-ink2">{movesUp.join(" ")}</p>}
        {/* It goes from an account that is sending; from one that isn't it can't, so it stays there. */}
        {dropping &&
          droppedFrom.map((a) => (
            <p key={`${a.provider}:${a.account}`} className="mt-2 text-sm text-ink2">
              {a.sending
                ? labelGoesWords(
                    dropping.name,
                    a.account,
                    a.provider,
                    gateOf(contacts, a.provider, a.account) === "sync",
                  )
                : labelStaysWords(a.account, a.provider)}
            </p>
          ))}
        {goesFrom > 0 && <p className="mt-2 text-sm text-ink2">{labelUndoWords(goesFrom)}</p>}
        {dropAccounts === "unknown" && (
          <p className="mt-2 text-sm text-ink2">{LABEL_ACCOUNTS_UNKNOWN}</p>
        )}
      </ConfirmDialog>
      {picking && (
        <MergeWithDialog
          from={picking}
          onClose={() => setPicking(null)}
          onPick={(other) => {
            setMerging({ a: picking.id, b: other.id });
            setPicking(null);
          }}
        />
      )}
      {merging && (
        <MergePeopleDialog
          a={merging.a}
          b={merging.b}
          onClose={() => setMerging(null)}
          onMerged={(done) => afterMerge(done, [Math.max(merging.a, merging.b)])}
        />
      )}
      {importing && (
        <ImportVcardDialog
          labels={data.labels}
          googleAccounts={sendingAddresses(contacts, "google")}
          icloudAccounts={sendingAddresses(contacts, "icloud")}
          labelProviders={contacts.accounts
            .filter((a) => a.lists.mode === "keep" && contacts.isSendingFor(a.provider, a.email))
            .map((a) => a.provider)}
          onClose={() => setImporting(false)}
          onReview={() => {
            // The import has announced its change; read the snapshot now rather than wait for it.
            dupes.reload();
            setDupesOpen(true);
          }}
        />
      )}
      {fromExport === "snapchat" && <SnapchatDialog {...exportProps} />}
      {(fromExport === "linkedin" || fromExport === "instagram") && (
        <NetworkDialog network={fromExport} {...exportProps} />
      )}
      {writtenTo && (
        <WrittenToDialog
          sendsTo={CONTACT_PROVIDERS.filter((p) => sendingAddresses(contacts, p).length > 0)}
          onLink={
            onOpenContactsSettings && (() => onOpenContactsSettings(CONNECTOR_ANCHORS.googleMail))
          }
          onClose={() => setWrittenTo(false)}
          onReview={() => {
            dupes.reload();
            setDupesOpen(true);
          }}
        />
      )}
      {exporting && <ExportPeopleDialog choices={exporting} onClose={() => setExporting(null)} />}
      {logging && (
        <EntryDialog
          title={
            logging.entry
              ? say("Change this {kind}", { kind: kindNoun(logging.entry.kind) })
              : say("Log something with {displayName}", {
                  displayName: logging.person.display_name,
                })
          }
          initial={
            logging.entry
              ? {
                  kind: logging.entry.kind,
                  on_date: logging.entry.on_date,
                  note: logging.entry.note,
                }
              : undefined
          }
          defaultKind={logging.kind}
          zone={zone}
          save={(v) => saveEntry(logging.person, logging.entry, v)}
          onClose={() => setLogging(null)}
        />
      )}
      <ConfirmDialog
        open={deletingEntry !== null}
        title={say("Delete this entry?")}
        confirmLabel={say("Delete entry")}
        danger
        busy={entryBusy}
        initialFocus="cancel"
        helpId="people-timeline"
        onConfirm={() => void confirmDeleteEntry()}
        onClose={() => setDeletingEntry(null)}
      >
        <p className="mt-2 text-sm text-ink2">
          {say("It is taken off the timeline of everyone it names. This can't be undone.")}
        </p>
      </ConfirmDialog>
      {editor && (
        <PersonEditor
          person={editor.person}
          section={editor.section}
          initialName={editor.name}
          googleAccounts={sendingAddresses(contacts, "google")}
          icloudAccounts={sendingAddresses(contacts, "icloud")}
          zone={zone}
          onClose={() => setEditor(null)}
          onSaved={saved}
        />
      )}
      <ConfirmDialog
        open={trashing !== null}
        title={
          trashing
            ? trashing.targets.length === 1
              ? say("Move {displayName} to Trash?", {
                  displayName: trashing.targets[0].display_name,
                })
              : say("Move {n} people to Trash?", { n: trashing.targets.length })
            : say("Move to Trash?")
        }
        confirmLabel={say("Move to Trash")}
        danger
        initialFocus="cancel"
        helpId="people-trash"
        onConfirm={() => {
          const t = trashing;
          setTrashing(null);
          if (!t) return;
          const ticked = t.sources.filter((s) => trashTicked.has(accountKey(s)));
          void toTrash(
            t.targets,
            ticked.map((s) => s.id),
          );
        }}
        onClose={() => setTrashing(null)}
      >
        <p>
          {sayCount(
            trashAccounts.length,
            "They wait in Trash for 30 days, and you can undo this right after. Unless you tick the box below, their {providerNames} contacts are left alone.",
            "They wait in Trash for 30 days, and you can undo this right after. Unless you tick a box below, their {providerNames} contacts are left alone.",
            { providerNames: providerNames(trashAccounts.map((s) => s.provider)) },
          )}
        </p>
        {trashAccounts.map((s) => (
          <DeleteThereTick
            key={accountKey(s)}
            provider={s.provider}
            account={s.account}
            checked={trashTicked.has(accountKey(s))}
            onChange={(on) =>
              setTrashTicked((now) => {
                const next = new Set(now);
                if (on) next.add(accountKey(s));
                else next.delete(accountKey(s));
                return next;
              })
            }
          />
        ))}
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting !== null}
        title={
          deleting
            ? say("Delete {name} for good?", { name: deleting.name })
            : say("Delete for good?")
        }
        confirmLabel={say("Delete for good")}
        danger
        busy={deleteBusy}
        initialFocus="cancel"
        helpId="people-trash"
        onConfirm={() => void confirmDeleteNow()}
        onClose={() => setDeleting(null)}
      >
        <p className="mt-2 text-sm text-ink2">
          {say("Their details and labels are deleted too. This can't be undone.")}
        </p>
      </ConfirmDialog>
      <UndoStrip notices={undo.notices} onUndo={undo.undo} onDismiss={dismissNotice} />
    </div>
  );
}
