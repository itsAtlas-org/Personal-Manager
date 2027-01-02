// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The click-to-open detail popup for a calendar event (card 6 follow-up). PM is the calendar
// aggregator, so this surfaces everything the mirror holds — source calendar, when, busy/free,
// location, attendees + organiser, conferencing, recurrence, description, any linked milestone or PM
// flag, and the project it belongs to, with the choice of one (EventProject) — plus buttons to open
// the event in its source calendar or its project, and, on an event the user is invited to (#884,
// C14b), "Going?" with Yes, No and Maybe. On a calendar shared with the user to view only, the line
// saying so offers to ask its owner for edit access (C20b): an email PM opens in the mail app for
// the user to send, never one PM sends. It's an in-place floating panel (the pinboard folder-popup pattern): fixed-position, clamped to the
// viewport, dismissed by click-outside or Escape. The description is the one piece of untrusted
// provider text, so it renders only through a sanitising boundary: `<Markdown>`, or, for a Google
// description with formatting, `RichDescription` (C19b). Its mail links open the mail app with the
// address alone (`useMailLink`), and a link that would open inside PM's own window does nothing.
//
// A NON-MODAL dialog, and staying one: it takes initial focus and hands focus back on Escape/Close
// (`useRestoreFocus`), but no focus trap and no `aria-modal` — the calendar behind it stays live and
// clicking another event is how you move between them. See the focus block in the body.
//
// Every action here is conditional on the event actually having somewhere to go: "Open in Project"
// only with a linked project or milestone, the source link only with an `html_link`. There is
// deliberately no "Open in Pinboard" — this popup opens for SYNCED events only (CalendarView routes its two
// first-party overlays, milestones and pinboard entries, straight to their own destination on click),
// so that button pointed at the Pinboard from every event that had nothing to do with it.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
} from "react";
import type {
  AccessAsk,
  Calendar,
  CalendarEvent,
  EventModMark,
  EventPerson,
  Flag,
  OwedKnownGuest,
  OwedMeeting,
  Rsvp,
  RsvpScope,
  WaitingChange,
  WriteOutcome,
} from "../../../lib/types";
import {
  askConnectedText,
  askLabel,
  askText,
  JOIN_FAILED,
  OPEN_FAILED,
} from "../../../lib/calendarEdit/editReasons";
import { responseLabel, type Reply } from "../../../lib/calendarEdit/guests";
import { linkTarget, parseDescription } from "../../../lib/calendarEdit/descriptionHtml";
import { eventFlags, eventGuests, getPerson, openUrl, owedMeetings } from "../../../lib/ipc";
import { dismissLinkFailure } from "../../../lib/linkFailure";
import type { Whose } from "../../../lib/birthdays";
import { titleParts } from "../../../lib/eventPeople";
import { eventIsPast, isOwedEvent } from "../../../lib/meetings";
import { categoriesOn } from "../../../lib/outlookCategories";
import { useRestoreFocus } from "../../../lib/useRestoreFocus";
import { useDepth } from "../../../theme";
import { ownColour } from "../../../theme/eventPalette";
import { Button, CopyLinkButton, IconButton } from "../../ui";
import { MeetCard } from "../../people/MeetCard";
import { Markdown } from "../../../lib/markdown";
import { RsvpControl } from "../edit/RsvpControl";
import { ServiceContext, serviceOf } from "../edit/service";
import { BirthdayOnEvent } from "./BirthdayOnEvent";
import { EventProject } from "./EventProject";
import { NamedTitle } from "./NamedTitle";
import { PeopleOnEvent } from "./PeopleOnEvent";
import { Field } from "./PopoverField";
import { showAsLabel } from "./showAs";
import { WaitingOnEvent, type OnAnswer } from "./WaitingChanges";
import { RichDescription } from "./RichDescription";
import { stopLinkAuxClick, useMailLink } from "./useMailLink";
import { sourceLabel } from "./sourceLabel";
import { repeatsText, whenText } from "./whenText";
import { say, sayAs, sayCommas } from "../../../kit/lib/words";

interface Props {
  event: CalendarEvent;
  /** The clicked element's on-screen rect, so the panel opens beside it. */
  anchor: DOMRect;
  /** The owning calendar (name + provider), when resolvable. */
  calendar: Calendar | null;
  /** The calendar's source colour. */
  color: string;
  /** Open with the project choice showing and focused (the right-click menu's "Project…"). */
  pickProject?: boolean;
  onClose: () => void;
  onOpenProject?: (project: string) => void;
  /** Open a person's record (spec 3.1). Given, a guest PM knows from People is a link to their
   *  record; without it (Focus › Upcoming) every guest is plain text and PM never looks them up. */
  onOpenPerson?: (uid: string) => void;
  /** Whose birthday it is, and whether this window may change the date on them. */
  birthday?: Whose | null;
  changesPeople?: boolean;
  /** The mod that has this event in its list, and the way to its tab when one can be opened. */
  mark?: EventModMark;
  onOpenMod?: () => void;
  /** The mods it can be added to. */
  addTo?: readonly { name: string; onAdd: () => void }[];
  /** What PM may do to the event (#884). Passed only by CalendarView; without it the popover is
   *  read-only, as FocusUpcoming shows it. */
  editing?: PopoverEditing;
  /** A change of this event that isn't sent yet, and how PM is answered about it (#1723). */
  waiting?: { change: WaitingChange; onAnswer: OnAnswer } | null;
  /** "Log who you met" (spec 6.3): opens the meeting card for this occurrence. Offered for an event
   *  that is over, any event (guests or none); without it (Focus › Upcoming) there is no button. An
   *  event PM would ask about (#1224) shows the card here instead, its guests who accepted ticked. */
  onLogMeeting?: () => void;
  /** Filled with a way to close the panel from outside it (CalendarView's Ctrl+Z), handing focus
   *  back as Escape does. */
  closeRef?: MutableRefObject<(() => void) | null>;
  /** How the repeating event a Google row belongs to repeats, in Google Calendar's words, or null
   *  when PM can't say. Without it the line reads "Repeats" (C9b-2). */
  describeSeries?: (eventId: string) => Promise<string | null>;
}

/** The popover's editing actions. */
export interface PopoverEditing {
  /** Offer Edit (something about the event may change). */
  canEdit: boolean;
  /** Offer Delete. */
  canDelete: boolean;
  /** Delete is "Remove": it takes the user's copy of someone else's event off their calendar
   *  (C14d). */
  removes?: boolean;
  /** Offer Duplicate (C18c): a copy the user can change before it's created, on any calendar. */
  canDuplicate: boolean;
  /** Why the event can't be changed, or a part of it, when that's so; a line under the actions. */
  reason: string | null;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  /** Copies the user can reply from, the one shown first (C14b). Empty or absent: no reply strip. */
  rsvp?: readonly PopoverRsvp[];
  /** On a calendar shared with you to view only: whom to ask for edit access, and how (C20b). Shown
   *  with the reason line, so only where there is one. */
  ask?: PopoverAsk | null;
}

/** Asking a view-only calendar's owner for edit access (C20b, plan Q10). */
export interface PopoverAsk {
  owner: string;
  /** The owner is one of the user's own Google accounts in PM: a sentence on how to share it from
   *  there, and no email. */
  connected: boolean;
  /** This account's address, for the words. */
  own: string | null;
  /** The calendar's name, for the words. */
  calendar: string;
  /** Opens the email in the mail app (the backend decides to whom, and what it says). */
  onAsk: () => Promise<AccessAsk>;
}

/** One copy of the event the user can reply from. */
export interface PopoverRsvp {
  /** The copy's row id: a React key. */
  key: string;
  current: Reply | null;
  repeating: boolean;
  forWhom: string | null;
  /** The account the reply goes out as, when there's more than one it could be. */
  replyAs: string | null;
  onReply: (reply: Rsvp, scope: RsvpScope | null) => Promise<WriteOutcome>;
}

const MARGIN = 8;

/** Where the rest of a description PM's copy cut short is. */
function restOfDescription(provider: string | undefined): string {
  switch (provider) {
    case "google":
      return say("The rest is in Google Calendar.");
    case "outlook":
    case "microsoft":
      return say("The rest is in Outlook.");
    case "icloud":
      return say("The rest is in iCloud.");
    default:
      return say("The rest is in the calendar it comes from.");
  }
}

/** The reason line of an event on a calendar shared with you to view only, with the ask for edit
 *  access after it (C20b): an inline button that opens an email in the mail app, and a status line
 *  under it saying what came of that. The status line is there, empty, from the start: a live region
 *  that appears together with its words isn't announced (critique C2-L2). Keyed by the event, so a
 *  re-pointed pop-up never shows the last event's answer. A long address wraps anywhere. */
function AskLine({ reason, ask }: { reason: string; ask: PopoverAsk }) {
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState("");
  const onClick = () => {
    // aria-disabled, not disabled, so focus stays on the button while it waits.
    if (asking) return;
    setAsking(true);
    // Emptied first, as the mail links' line is: a second try that ends the same way is said again
    // (a live region whose words don't change announces nothing) and is seen to have happened.
    setSaid("");
    // Anything the command refuses with comes back as the backend's own words.
    void ask
      .onAsk()
      .then(
        (result) => askText(result, ask.calendar),
        (e: unknown) =>
          askText(
            { outcome: "failed", message: typeof e === "string" ? e : String(e) },
            ask.calendar,
          ),
      )
      .then((text) => {
        setSaid(text);
        setAsking(false);
      });
  };
  return (
    <>
      <p>
        {reason}{" "}
        <button
          type="button"
          aria-disabled={asking || undefined}
          onClick={onClick}
          className="border-0 bg-transparent p-0 text-left align-baseline text-accent-text underline decoration-dotted underline-offset-2 transition [overflow-wrap:anywhere] hover:brightness-110 motion-reduce:transition-none"
        >
          {askLabel(ask.owner)}
        </button>
      </p>
      <p role="status" className="text-ink3 [overflow-wrap:anywhere]">
        {said}
      </p>
    </>
  );
}

/** What a meeting's service calls the code to type on the phone (Rust `calendar::DialCode`). */
function dialCodeName(kind: string): string {
  switch (kind) {
    case "pin":
      return say("PIN");
    case "access_code":
      return say("Access code");
    case "meeting_code":
      return say("Meeting code");
    case "passcode":
      return say("Passcode");
    case "password":
      return say("Password");
    case "conference_id":
      return say("Conference ID");
    default:
      return say("Code");
  }
}

export function CalendarEventPopover({
  event,
  anchor,
  calendar,
  color,
  pickProject,
  onClose,
  onOpenProject,
  onOpenPerson,
  birthday = null,
  changesPeople = false,
  mark,
  onOpenMod,
  addTo,
  editing,
  waiting,
  onLogMeeting,
  closeRef,
  describeSeries,
}: Props) {
  const { showPower } = useDepth();
  // The colour the event was given in Google, if any: its label's, else its own.
  const own = ownColour(event);
  const categories = categoriesOn(event);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [flags, setFlags] = useState<Flag[]>([]);
  // How a Google occurrence's repeating event repeats, kept with the event it was asked for.
  const [seriesWords, setSeriesWords] = useState<{ id: string; words: string } | null>(null);
  // Shown only while that event is: the keyboard path re-points this mounted panel at another chip
  // (see the focus block), and the last event's words must never show on the next one, not even
  // for one paint. Until they come, and when they can't, the line reads "Repeats".
  const words = seriesWords?.id === event.id ? seriesWords.words : null;

  // Position beside the anchor once measured: clamp horizontally, prefer below, flip above (or clamp
  // to the bottom) when there isn't room. Hidden until placed so it never flashes at 0,0. Measured
  // again when the repeat line's words or the flags arrive, since either can make the panel taller,
  // and one flipped above its chip would then grow over it; a move only when the numbers change.
  const place = useCallback(() => {
    const el = panelRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - w - MARGIN));
    let top = anchor.bottom + 6;
    if (top + h + MARGIN > window.innerHeight) {
      const above = anchor.top - 6 - h;
      top = above >= MARGIN ? above : Math.max(MARGIN, window.innerHeight - h - MARGIN);
    }
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  }, [anchor]);
  useLayoutEffect(() => place(), [place, words, flags.length]);
  // And whenever anything else changes its size: the reply strip's occurrence question and its
  // lines come and go inside it (C14 critiques C1-L4, C2-L3). jsdom has no ResizeObserver.
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => place());
    watch.observe(el);
    return () => watch.disconnect();
  }, [place]);
  const placed = pos !== null;

  // Focus handling for a NON-MODAL dialog. This panel is deliberately not a `Modal`: there is no
  // scrim, the calendar behind it stays live, and clicking a different event dismisses this one and
  // opens that one — so a focus TRAP and `aria-modal` would both be wrong, and this file's own test
  // asserts that they stay absent. What it does owe is the other half: it declares `role="dialog"`
  // and never moved focus into itself, so a keyboard user who opened it with Enter was still on the
  // chip, with the panel rendered LAST in the calendar's DOM — reaching its own Close / "Join the
  // call" buttons meant tabbing through every remaining event in the grid.
  //
  // The opener is keyed to `anchor`, not to mount: the mouse path unmounts the panel between events
  // (the outside-mousedown dismissal below fires first), but the keyboard path re-points the mounted
  // instance at a new chip, and a mount-only capture would hand focus back to the first chip of the
  // session. See `useRestoreFocus`.
  const restoreFocus = useRestoreFocus(true, anchor);

  // Escape and the Close button leave focus nowhere, so they hand it back. An outside click has
  // already moved focus to whatever was clicked, so it deliberately does not.
  const dismiss = useCallback(() => {
    restoreFocus();
    onClose();
  }, [restoreFocus, onClose]);

  // Closed from outside (Ctrl+Z bringing an event back reflows the grid under the panel): focus goes
  // back to the chip if it was in the panel, which is about to go; if it's already back in the grid,
  // it stays where it is.
  useEffect(() => {
    if (!closeRef) return;
    closeRef.current = () => {
      if (panelRef.current?.contains(document.activeElement)) restoreFocus();
      onClose();
    };
    return () => {
      closeRef.current = null;
    };
  }, [closeRef, restoreFocus, onClose]);

  // Move focus onto the panel once it has been PLACED, and again when it's re-pointed at another
  // chip. Keyed on `placed`, which is only true after the measuring layout effect above: until then
  // the panel is `visibility: hidden`, and a hidden element cannot take focus. Never on a later
  // move: the repeat line's words arriving re-place the panel, and focus the user has since taken
  // elsewhere (Tab out to the grid) must stay there.
  useEffect(() => {
    if (!placed) return;
    const el = panelRef.current;
    // Never steal focus back from a child the user has already reached.
    if (el && !el.contains(document.activeElement)) el.focus();
  }, [anchor, placed]);

  // Dismiss on Escape or a click/tap outside the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    const onDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [dismiss, onClose]);

  // Load any PM flags anchored on this event's UID. The last event's go first, whatever this one's
  // read comes to: re-pointed at another chip, a read that fails mustn't leave them up.
  useEffect(() => {
    setFlags([]);
    if (!event.uid) return;
    let alive = true;
    eventFlags(event.uid)
      .then((f) => {
        if (alive) setFlags(f);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [event.uid]);

  // How a Google occurrence's repeating event repeats, in Google Calendar's words: asked once per
  // event shown (C9b-2). A feed's row has its own words and never asks.
  useEffect(() => {
    if (!event.recurring || !event.series_id || !describeSeries) return;
    const id = event.id;
    let alive = true;
    describeSeries(id)
      .then((said) => {
        const text = said?.trim();
        if (alive && text) setSeriesWords({ id, words: text });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [event.id, event.recurring, event.series_id, describeSeries]);

  // Who is on it in PM, for their names in the title: this event's alone, as the project's is.
  const [onIt, setOnIt] = useState<{ id: string; people: EventPerson[] } | null>(null);
  const onPeople = useCallback(
    (people: EventPerson[]) => setOnIt({ id: event.id, people }),
    [event.id],
  );
  const inPm = onIt?.id === event.id ? onIt.people : [];

  // The project there is to open (the linked one, else a milestone's), as the Project line reports
  // it, kept with the event it's of.
  const [linked, setLinked] = useState<{ id: string; project: string | null } | null>(null);
  const onLinked = useCallback(
    (project: string | null) =>
      setLinked((was) =>
        was?.id === event.id && was.project === project ? was : { id: event.id, project },
      ),
    [event.id],
  );
  const openable = linked?.id === event.id ? linked.project : null;

  const attendees = event.attendees ?? [];

  // Which guests PM knows from People (not in Trash), asked once when the popover opens on an event
  // (and again only if it is re-pointed at another): the guests' addresses go to the backend, the
  // people it matches come back. Kept with the event it was asked for, so one event's people never
  // show on the next. A failed read leaves every guest as plain text, with nothing said.
  const addresses = attendees.map((a) => a.email ?? "").join("\n");
  const canLookUp = !!onOpenPerson && attendees.some((a) => a.email);
  const [known, setKnown] = useState<{ id: string; byEmail: Map<string, OwedKnownGuest> } | null>(
    null,
  );
  useEffect(() => {
    if (!canLookUp) return;
    let alive = true;
    eventGuests(event.attendees ?? [])
      .then((got) => {
        if (!alive) return;
        setKnown({
          id: event.id,
          byEmail: new Map(got.known.map((g) => [g.email.trim().toLowerCase(), g])),
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // `event.attendees` is what `addresses` is made of; the address list is the dependency, so a new
    // array with the same guests doesn't ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id, addresses, canLookUp]);
  const people = known?.id === event.id ? known.byEmail : null;

  // The question itself, on an event PM is asking about (#1224): over, with an iCal id and guests,
  // and on the owed list. One read when the popover opens (like the guest lookup above), kept with the
  // event it was asked for so one event's card never shows on the next. A failed read leaves "Log
  // who you met", which works for any past event.
  const [owed, setOwed] = useState<{ id: string; meeting: OwedMeeting } | null>(null);
  const [answered, setAnswered] = useState<{ id: string; words: string } | null>(null);
  const wantsCard =
    !!onLogMeeting && !!event.uid && attendees.length > 0 && eventIsPast(event, new Date());
  useEffect(() => {
    if (!wantsCard) return;
    let alive = true;
    owedMeetings()
      .then((list) => {
        if (!alive) return;
        const hit = Array.isArray(list) ? list.find((m) => isOwedEvent(m, event)) : undefined;
        setOwed(hit ? { id: event.id, meeting: hit } : null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // The occurrence is what is asked about: its id and start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id, event.start, event.uid, wantsCard]);
  const owedHere = owed?.id === event.id ? owed.meeting : null;
  const answeredHere = answered?.id === event.id ? answered.words : null;

  async function openGuest(id: number) {
    try {
      const person = await getPerson(id);
      if (person?.uid) onOpenPerson?.(person.uid);
    } catch {
      // A link that can't be followed just doesn't go.
    }
  }

  // A Google description draws its formatting when it has some Google writes (C19b, critique C1-H1);
  // any other keeps the Markdown path, as Outlook's and a feed's always do (DECISIONS 10-10: their
  // "<https://…>" addresses are links there). Read once per description, not per render.
  const google = calendar?.provider === "google";
  const rich = useMemo(() => {
    if (!google || !event.description) return null;
    const parsed = parseDescription(event.description);
    return parsed.markup ? parsed.doc : null;
  }, [google, event.description]);
  const mail = useMailLink(event.id);
  // Join the call pressed and the browser didn't open: said under it, for this event only (a
  // re-pointed pop-up never shows another's), Copy link being beside it. An earlier link's notice
  // goes first (lib/linkFailure.ts), so it never shows beside this line.
  const [joinFailed, setJoinFailed] = useState<string | null>(null);
  const joinCall = (link: string) => {
    setJoinFailed(null);
    dismissLinkFailure();
    const on = event.id;
    openUrl(link).catch(() => setJoinFailed(on));
  };
  // "Open in Google Calendar" likewise, said under the actions.
  const [openFailed, setOpenFailed] = useState<string | null>(null);
  const openSource = (link: string) => {
    setOpenFailed(null);
    dismissLinkFailure();
    const on = event.id;
    openUrl(link).catch(() => setOpenFailed(on));
  };
  // A Markdown description's mail links open as the formatted view's do (whose own handler has
  // already taken its own), and a link that would load inside PM's window (a relative one, or one
  // `safeUrl` emptied) does nothing. Web links are `useExternalLinks`', left to it.
  const onDescriptionClick = (e: ReactMouseEvent) => {
    const anchor = e.target instanceof Element ? e.target.closest("a") : null;
    if (anchor === null || e.defaultPrevented) return;
    const href = anchor.getAttribute("href") ?? "";
    if (anchor.target === "_blank" && /^https?:\/\//i.test(href)) return;
    e.preventDefault();
    const target = linkTarget(href);
    if (target !== null && /^mailto:/i.test(target)) mail.open(target);
  };

  // A `role="dialog"` with a blank accessible name is announced as an unnamed dialog, and the
  // heading below would render empty beside it. Every producer of `summary` does already substitute
  // something — Google's parse writes this exact string, the milestone overlay always appends
  // " · <project>", and the pinboard overlay falls back to "deadline" — but that is three unconnected
  // guarantees, one of them in Rust, with nothing pinning them. A fourth source (an ICS import, a new
  // overlay) inherits the naming rule for free by landing here instead.
  const title = event.summary.trim() || say("(no title)");

  // What the strip of actions holds; with none of them it isn't drawn.
  const openInProject = openable && onOpenProject ? () => onOpenProject(openable) : null;
  const logMeeting =
    onLogMeeting && eventIsPast(event, new Date()) && !(owedHere && !answeredHere)
      ? onLogMeeting
      : null;
  const hasActions = !!(
    onOpenMod ||
    addTo?.length ||
    event.html_link ||
    openInProject ||
    logMeeting ||
    editing?.canDuplicate ||
    editing?.canEdit ||
    editing?.canDelete
  );

  return (
    <div
      ref={panelRef}
      role="dialog"
      // No `aria-modal`: the calendar behind this stays live and Tab must be able to leave.
      aria-label={title}
      tabIndex={-1}
      // Its own help in the calendar view, on the panel rather than the grid's (C20b). Without
      // `editing` (Focus › Upcoming) the help is the agenda's around it.
      data-help={editing ? "calendar-event" : undefined}
      // Month's "+N more" list (DayListPanel) leaves a press or an Escape here to these details.
      data-event-details=""
      // A short window gives it all but the margin it's placed with (MARGIN, twice).
      className="pm-paper pm-cal-pop fixed z-50 flex max-h-[75vh] [@media(max-height:700px)]:max-h-[calc(100vh-16px)] w-[340px] flex-col overflow-hidden rounded-[var(--radius)] border border-border2 bg-panel shadow-2xl focus:outline-none"
      style={{
        left: pos?.left ?? anchor.left,
        top: pos?.top ?? anchor.bottom + 6,
        visibility: pos ? "visible" : "hidden",
      }}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-border px-3 py-2.5">
        <div className="min-w-0">
          <h2 className="break-words font-head text-sm font-semibold text-ink">
            <NamedTitle parts={titleParts(title, inPm)} onOpenPerson={onOpenPerson} />
          </h2>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-ink3">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ background: color }}
            />
            <span className="truncate">{calendar?.name ?? say("Calendar")}</span>
          </div>
        </div>
        <IconButton label={say("Close")} onClick={dismiss} className="shrink-0">
          ×
        </IconButton>
      </div>

      {/* Body */}
      <div className="flex flex-col gap-2 overflow-y-auto px-3 py-3">
        <Field label={say("When")}>
          <div>{whenText(event)}</div>
          {event.recurring && <div className="mt-0.5 text-ink3">{words ?? repeatsText(event)}</div>}
        </Field>

        {waiting && (
          <WaitingOnEvent key={`${waiting.change.id}:${waiting.change.rev}`} {...waiting} />
        )}
        {birthday && (
          <BirthdayOnEvent
            key={`birthday:${event.id}`}
            event={event}
            whose={birthday}
            onOpenPerson={onOpenPerson}
            canChange={changesPeople}
          />
        )}
        {event.show_as && <Field label={say("Shows as")}>{showAsLabel(event.show_as)}</Field>}
        {own && (
          // The colour the event was given in Google, by name: what carries it for anyone who can't
          // tell the fill's hue (the colour-blind axis doesn't recolour it).
          <Field
            label={
              categories.length > 0
                ? say("Categories")
                : event.label?.name
                  ? sayAs("event", "Label")
                  : say("Colour")
            }
          >
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-ink4"
                style={{ background: own.hex }}
              />
              {categories.length > 0 ? sayCommas(categories) : own.name}
            </span>
          </Field>
        )}
        {!own && categories.length > 0 && (
          <Field label={say("Categories")}>{sayCommas(categories)}</Field>
        )}
        {mark && (
          // The mod's own words, and no more than the views draw.
          <Field label={mark.label}>{mark.today ?? mark.title}</Field>
        )}
        {event.location && <Field label={say("Where")}>{event.location}</Field>}

        {event.organizer && <Field label={say("Organiser")}>{event.organizer}</Field>}

        {attendees.length > 0 && (
          <Field label={say("Guests")}>
            <ul className="flex flex-col gap-0.5">
              {attendees.map((a, i) => {
                const resp = responseLabel(a.response);
                const person = a.email ? people?.get(a.email.trim().toLowerCase()) : undefined;
                return (
                  <li key={a.email ?? a.name ?? i} className="flex min-w-0 gap-1">
                    {/* A long address gives way, never the answer after it. */}
                    <span className="truncate" title={a.email ?? undefined}>
                      {person ? (
                        <button
                          type="button"
                          className="text-accent-text underline underline-offset-2 hover:brightness-110"
                          aria-label={say("Open {displayName}", {
                            displayName: person.display_name,
                          })}
                          onClick={() => void openGuest(person.id)}
                        >
                          {person.display_name}
                        </button>
                      ) : (
                        (a.name ?? a.email ?? say("(unknown)"))
                      )}
                      {a.optional ? ` ${say("(optional)")}` : ""}
                    </span>
                    {resp ? <span className="shrink-0 text-ink3">— {resp}</span> : null}
                  </li>
                );
              })}
            </ul>
          </Field>
        )}

        {owedHere && !answeredHere && (
          // Under Guests, full width: the card has its own ticks, note and buttons.
          <section
            aria-label={say("Who did you meet?")}
            data-help="people-meet"
            className="mt-1 flex flex-col gap-2 border-t border-border pt-2"
          >
            <h3 className="font-num text-xs text-ink3">{say("Who did you meet?")}</h3>
            <MeetCard
              meeting={owedHere}
              bare
              hideHeader
              onOpenPerson={onOpenPerson}
              onAnswered={(_, how) => {
                setAnswered({
                  id: event.id,
                  words: how === "logged" ? say("Saved.") : say("Skipped."),
                });
                // The card, with the button that held focus, is about to go: keep focus in the
                // dialog rather than letting it fall to the page.
                panelRef.current?.focus();
              }}
            />
          </section>
        )}
        {owedHere && (
          // In the tree from the moment the card is, empty, so the words put in it are announced.
          <p role="status" className="text-xs text-ink3">
            {answeredHere}
          </p>
        )}

        {event.conference_url && (
          <Field label={say("Call")}>
            <span className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => joinCall(event.conference_url!)}
                className="truncate text-left text-accent-text hover:brightness-110"
              >
                {say("Join the call →")}
              </button>
              {/* For joining from another browser, or sending the link on. */}
              <CopyLinkButton
                url={event.conference_url}
                to={say("the call")}
                size="xs"
                className="shrink-0"
              />
            </span>
            {/* Always there (empty, it takes no room), so a screen reader hears it. */}
            <p role="status" className="text-st-due">
              {joinFailed === event.id ? JOIN_FAILED : ""}
            </p>
          </Field>
        )}
        {showPower && event.dial_in && (
          <Field label={say("Phone")}>
            <span className="select-text font-num">{event.dial_in.number}</span>
            {event.dial_in.codes.map((code) => (
              <div key={code.kind} className="select-text">
                <span className="text-ink3">{dialCodeName(code.kind)}</span>{" "}
                <span className="font-num">{code.value}</span>
              </div>
            ))}
            {event.dial_in.more && (
              <button
                type="button"
                onClick={() => joinCall(event.dial_in!.more!)}
                className="text-left text-accent-text hover:brightness-110"
              >
                {say("Numbers for other countries →")}
              </button>
            )}
            {!event.conference_url && (
              <p role="status" className="text-st-due">
                {joinFailed === event.id ? JOIN_FAILED : ""}
              </p>
            )}
          </Field>
        )}

        <PeopleOnEvent
          key={`people-${event.id}`}
          eventId={event.id}
          past={eventIsPast(event, new Date())}
          onOpenPerson={onOpenPerson}
          onPeople={onPeople}
        />

        <EventProject
          key={`project:${event.id}`}
          event={event}
          placed={placed}
          pick={pickProject ? anchor : null}
          onProject={onLinked}
        />

        {flags.length > 0 && (
          <Field label={say("Flags")}>
            <ul className="flex flex-col gap-0.5">
              {flags.map((f) => (
                <li key={f.id} className="truncate text-ink2">
                  {f.type.replace(/-/g, " ")}
                </li>
              ))}
            </ul>
          </Field>
        )}

        {event.description && (
          // It hears clicks on its links only, which the keyboard sends as links do.
          <div
            className="pm-event-desc mt-1 border-t border-border pt-2 text-xs text-ink2"
            onClick={onDescriptionClick}
            // A middle-click is never a click: the Markdown path's links need the guard too.
            onAuxClick={stopLinkAuxClick}
          >
            {rich !== null ? (
              <RichDescription doc={rich} onMail={mail.open} />
            ) : (
              <Markdown plainLines>{event.description}</Markdown>
            )}
            {event.description_cut && (
              <p className="mt-1 text-ink3">{restOfDescription(calendar?.provider)}</p>
            )}
            {/* Always there (empty, it takes no room), so a screen reader hears it when a mail link
                didn't open; selectable, so the address can be copied. */}
            <p role="status" className="text-st-due">
              {mail.failure ?? ""}
            </p>
          </div>
        )}

        {/* Everything-level provenance: status, visibility, recurrence UID, timestamps. */}
        {showPower && (
          <div className="mt-1 flex flex-col gap-1 border-t border-border pt-2 text-[0.6875rem] text-ink3">
            {event.status && <div>{say("Status: {status}", { status: event.status })}</div>}
            {event.visibility && (
              <div>{say("Visibility: {visibility}", { visibility: event.visibility })}</div>
            )}
            {event.uid && <div className="break-all">{say("UID: {uid}", { uid: event.uid })}</div>}
            {event.updated && <div>{say("Updated: {updated}", { updated: event.updated })}</div>}
          </div>
        )}
      </div>

      {/* "Going?", at the foot of the card as Google puts it: one per copy the user can reply
          from (an invitation mirrored on two of their calendars names each). No note here: PM
          doesn't know the note Google holds until the editor reads it (C14 spec Q2). */}
      {editing?.rsvp && editing.rsvp.length > 0 && (
        <div className="flex flex-col gap-2.5 border-t border-border px-3 py-2.5">
          {editing.rsvp.map((copy) => (
            <ServiceContext.Provider key={copy.key} value={serviceOf(copy.key)}>
              <RsvpControl
                current={copy.current}
                repeating={copy.repeating}
                forWhom={copy.forWhom}
                replyAs={copy.replyAs}
                note={null}
                title={title}
                onReply={(reply, _note, scope) => copy.onReply(reply, scope)}
              />
            </ServiceContext.Provider>
          ))}
        </div>
      )}

      {/* Actions */}
      {hasActions && (
        <div
          className="flex flex-wrap gap-2 border-t border-border px-3 py-2.5"
          data-part="event-actions"
        >
          {event.html_link && (
            <>
              <Button variant="secondary" size="sm" onClick={() => openSource(event.html_link!)}>
                {sourceLabel(calendar?.provider)}
              </Button>
              <CopyLinkButton url={event.html_link} to={say("this event")} />
            </>
          )}
          {openInProject && (
            <Button variant="tertiary" size="sm" onClick={openInProject}>
              {say("Open in Project")}
            </Button>
          )}
          {onOpenMod && mark && (
            <Button variant="tertiary" size="sm" onClick={onOpenMod}>
              {say("Open in {tab}", { tab: mark.tab })}
            </Button>
          )}
          {addTo?.map(({ name, onAdd }) => (
            <Button key={name} variant="tertiary" size="sm" onClick={onAdd}>
              {say("Add to {name}", { name })}
            </Button>
          ))}
          {logMeeting && (
            <Button
              variant="secondary"
              size="sm"
              data-help="people-meet"
              onClick={() => {
                // Focus back to the event's chip first, for the card that opens next to return it there.
                restoreFocus();
                logMeeting();
              }}
            >
              {say("Log who you met")}
            </Button>
          )}
          {/* Duplicate first of the event's own actions, taking the row's push to the right from
            whichever comes first (critique C2-L6). */}
          {editing?.canDuplicate && (
            <Button
              variant="tertiary"
              size="sm"
              className="ml-auto"
              onClick={() => {
                // As Edit below: focus back to the chip, for what opens next to return it there.
                restoreFocus();
                editing.onDuplicate();
              }}
            >
              {say("Duplicate")}
            </Button>
          )}
          {editing?.canEdit && (
            <Button
              variant="primary"
              size="sm"
              className={editing.canDuplicate ? undefined : "ml-auto"}
              onClick={() => {
                // As Delete below: focus back to the chip, for the editor to return it there.
                restoreFocus();
                editing.onEdit();
              }}
            >
              {say("Edit")}
            </Button>
          )}
          {editing?.canDelete && (
            <Button
              variant="danger"
              size="sm"
              className={editing.canEdit || editing.canDuplicate ? undefined : "ml-auto"}
              onClick={() => {
                // Back to the event's chip first, so the delete dialog that opens next returns
                // focus there when it closes, rather than to this button, which is about to go.
                restoreFocus();
                editing.onDelete();
              }}
            >
              {editing.removes ? say("Remove") : say("Delete")}
            </Button>
          )}
        </div>
      )}
      {/* Always there with the link (empty, it takes no room), so a screen reader hears it. */}
      {event.html_link && (
        <p
          role="status"
          className={`px-3 text-xs text-st-due${openFailed === event.id ? " pb-2.5" : ""}`}
        >
          {openFailed === event.id ? OPEN_FAILED : ""}
        </p>
      )}
      {editing?.reason && (
        <div className="border-t border-border px-3 py-2 text-[0.6875rem] leading-relaxed text-ink3">
          {editing.ask && !editing.ask.connected ? (
            <AskLine key={event.id} reason={editing.reason} ask={editing.ask} />
          ) : (
            <p>
              {editing.reason}
              {/* The owner is one of the user's own accounts: how to share it from there. */}
              {editing.ask && (
                <span className="[overflow-wrap:anywhere]">
                  {" "}
                  {askConnectedText(editing.ask.owner, editing.ask.own)}
                </span>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
