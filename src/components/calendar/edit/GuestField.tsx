// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The editor's guest list, like Google Calendar's: add by address or from people already in your
// calendars, mark optional, take off, and the three guest permissions. Changes only the draft; the
// save says whether Google emails anyone.
//
// The box is a combobox in the CommandPalette's model: focus stays in it, the arrow keys move
// through the suggestions under it (in flow, so the editor's scroll never clips them), and nothing
// is picked until ArrowDown, so Enter adds what was typed (C12 critique C2-L3). Before anything is typed
// they are the people expected at this meeting, then those the user meets most (`expected`). Its Escape is its
// own while it has something to close or clear, never the editor's. A guest added back who is on
// Google's list (`base`, as it is now) is Google's entry, reply and all, so the save sends nothing for
// them; anyone else is a new guest. The organiser's address is never added: Google refuses any change
// to it, so the whole save would fail.

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  addressKey,
  guestSummary,
  isEmail,
  isRoomAddress,
  matchSuggestions,
  mergeGuestSuggestions,
  newGuest,
  responseLabel,
  sameAddress,
  splitAddresses,
  trimmed,
  type GuestSuggestion,
} from "../../../lib/calendarEdit/guests";
import { problemText } from "../../../lib/calendarEdit/editReasons";
import type { GuestDraft, GuestPerms } from "../../../lib/calendarEdit/eventDraft";
import { IconButton, Input } from "../../ui";
import { useService } from "./service";
import { say } from "../../../kit/lib/words";

interface Props {
  guests: GuestDraft[];
  /** Google's list as the editor last read it (its base, rebased after a conflict): a guest added
   *  back gets their entry from here. */
  base: readonly GuestDraft[];
  perms: GuestPerms;
  suggestions: readonly GuestSuggestion[];
  /** People who match what is typed (#1224), one row per address: asked once the box holds two
   *  characters. Picking one adds the ADDRESS only (the name is PM's, for the list). Without it, or
   *  when it fails, only the calendar's suggestions show. */
  fromPeople?: (query: string) => Promise<GuestSuggestion[]>;
  /** Who to offer while nothing is typed, the likeliest first: the people expected at this meeting, then
   *  those the user meets most. */
  expected?: readonly GuestSuggestion[];
  /** The box was opened, so `expected` is wanted. */
  onAsk?: () => void;
  /** The account saving it: never suggested. */
  me: string | null;
  /** The organiser's address, on the list or not: never suggested or added. */
  organizer: string | null;
  disabled: boolean;
  /** Google cut the list short: shown, not changeable. */
  omitted: boolean;
  /** A line the editor has about the list (a guest it took off), said under the box where this
   *  field's own notes are, while none of those is showing. */
  notice?: string | null;
  onChange: (guests: GuestDraft[]) => void;
  onPerms: (perms: GuestPerms) => void;
  /** Text left in the box on blur that isn't an address, or null once it's cleared or added: the
   *  editor refuses to save meanwhile (the DateField `onRejectDate` pattern). */
  onReject: (text: string | null) => void;
}

/** How long "Already on the list." stays under the box. */
const NOTE_MS = 4000;
/** The fewest characters before People is asked, and how long typing pauses first. */
const PEOPLE_MIN = 2;
const PEOPLE_DELAY_MS = 150;

const NOBODY: readonly GuestSuggestion[] = [];

const ALREADY = say("Already on the list.");
const ORGANISER = say("That's the organiser, who is on it already.");
const CUT_SHORT = say("Google didn't send this event's whole guest list, so PM can't change it.");

export function GuestField({
  guests,
  base,
  perms,
  suggestions,
  fromPeople,
  expected = NOBODY,
  onAsk,
  me,
  organizer,
  disabled,
  omitted,
  notice = null,
  onChange,
  onPerms,
  onReject,
}: Props) {
  const { outlook, icloud, say: worded } = useService();
  const id = useId();
  const listId = `${id}-suggestions`;
  const rejectId = `${id}-refused`;
  const summaryId = `${id}-summary`;
  const optionId = (i: number) => `${id}-option-${i}`;
  const permId = (p: keyof GuestPerms) => `${id}-${p}`;

  const [text, setTextState] = useState("");
  // The box's text as the handlers read it: a Tab's add and the blur after it are one keypress.
  const textRef = useRef("");
  const setText = (next: string) => {
    textRef.current = next;
    setTextState(next);
  };
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const rejectedRef = useRef<string | null>(null);
  const boxRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Where focus goes once a removed guest's row is gone (its × goes with it): the next row's ×, by
  // address, or null for the box. Undefined: nothing removed.
  const focusAfterRemove = useRef<string | null | undefined>(undefined);

  useEffect(
    () => () => {
      if (noteTimer.current !== null) clearTimeout(noteTimer.current);
    },
    [],
  );

  useEffect(() => {
    const target = focusAfterRemove.current;
    if (target === undefined) return;
    focusAfterRemove.current = undefined;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-remove]");
    const next = [...(buttons ?? [])].find((b) => b.dataset.remove === target);
    (next ?? boxRef.current)?.focus();
  }, [guests]);

  const locked = disabled || omitted;

  // People who match the typed text: asked after a short pause, and only the newest answer is kept (a
  // slow reply for "an" must not land over the one for "ann"). Rows stay while the next is awaited, so
  // the list doesn't flicker as the user types, but only while they still hold what is typed (below);
  // they go when the box is cleared or too short. A new answer reorders the rows under the keyboard,
  // so it clears the highlight: Enter never adds an address the user didn't see highlighted.
  const [answer, setAnswer] = useState<{ asked: string; rows: readonly GuestSuggestion[] } | null>(
    null,
  );
  const asked = useRef(0);
  const query = trimmed(text);
  useEffect(() => {
    const n = ++asked.current;
    if (!fromPeople || locked || [...query].length < PEOPLE_MIN) {
      setAnswer((prev) => (prev === null ? prev : null));
      return;
    }
    const timer = setTimeout(() => {
      fromPeople(query)
        .then((rows) => {
          if (n !== asked.current) return;
          setAnswer({ asked: query, rows });
          setActive(-1);
        })
        // A failed lookup leaves the calendar's suggestions as they were.
        .catch(() => {
          if (n !== asked.current) return;
          setAnswer(null);
          setActive(-1);
        });
    }, PEOPLE_DELAY_MS);
    return () => clearTimeout(timer);
    // `fromPeople` is the editor's and may change every render; the typed text is what is asked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, locked]);
  // Rows asked for an earlier text (the box has grown since) stay only while they still hold the
  // text, by address or name as the calendar's rows are matched: a row for "ann" is not pickable
  // under "annx".
  const people = useMemo(() => {
    if (!answer) return [];
    const q = query.toLowerCase();
    if (answer.asked.toLowerCase() === q) return answer.rows;
    return answer.rows.filter(
      (s) => s.email.toLowerCase().includes(q) || (s.name ?? "").toLowerCase().includes(q),
    );
  }, [answer, query]);
  const isOrganiser = (email: string) => organizer !== null && sameAddress(email, organizer);
  /** The organiser's and the user's own entries: shown, never changed. The organiser by address
   *  too, flagged by Google or not: the save never sends a change to them (`guestOps`). */
  const fixed = (g: GuestDraft) => g.organizer || g.self || isOrganiser(g.email);
  const offered = useMemo(
    () =>
      suggestions.filter(
        (s) => !(me && sameAddress(s.email, me)) && !(organizer && sameAddress(s.email, organizer)),
      ),
    [suggestions, me, organizer],
  );
  const present = guests.map((g) => g.email);
  const candidates = locked
    ? []
    : query === ""
      ? [...expected]
      : mergeGuestSuggestions(
          people,
          matchSuggestions(offered, text, present),
          present,
          [me, organizer].filter((a): a is string => !!a),
        );
  // Another list under the keyboard: the highlight goes, as for a new answer from People.
  useEffect(() => setActive(-1), [expected]);
  const showing = open && candidates.length > 0;
  const summary = guestSummary(guests);

  /** Tell the editor what the box refuses, only when that changes. */
  function reject(value: string | null) {
    if (rejectedRef.current === value) return;
    rejectedRef.current = value;
    setRejected(value);
    onReject(value);
  }

  function flash(words: string) {
    if (noteTimer.current !== null) clearTimeout(noteTimer.current);
    setNote(words);
    noteTimer.current = setTimeout(() => {
      noteTimer.current = null;
      setNote(null);
    }, NOTE_MS);
  }

  /** Add each of `people` not already on the list, in one change. */
  function add(people: readonly { email: string; name: string | null }[]) {
    const next = [...guests];
    let said: string | null = null;
    for (const p of people) {
      const email = p.email.trim();
      if (next.some((g) => sameAddress(g.email, email))) {
        said ??= ALREADY;
        continue;
      }
      // Off Google's list or on it, the organiser can't be changed (the backend's `check`).
      if (isOrganiser(email)) {
        said = ORGANISER;
        continue;
      }
      const back = base.find((g) => sameAddress(g.email, email));
      next.push(back ? { ...back } : newGuest({ email, name: p.name }));
    }
    if (said) flash(said);
    if (next.length > guests.length) onChange(next);
  }

  /** Add the addresses in `typed` and leave the rest in the box, refused; true when it held any. */
  function commit(typed: string): boolean {
    const pieces = splitAddresses(typed);
    const good = pieces.filter(isEmail);
    const rest = pieces.filter((p) => !isEmail(p)).join(" ");
    if (good.length > 0) add(good.map((email) => ({ email, name: null })));
    if (good.length > 0 || rest === "") setText(rest);
    reject(rest === "" ? null : good.length > 0 ? rest : typed.trim());
    setOpen(false);
    setActive(-1);
    return good.length > 0;
  }

  function pick(s: GuestSuggestion) {
    add([{ email: s.email, name: s.name }]);
    // Picked from those offered before typing: the next one may be there too.
    setOpen(trimmed(textRef.current) === "");
    setText("");
    reject(null);
    setActive(-1);
  }

  function remove(g: GuestDraft) {
    // Focus never falls to the page behind the dialog when the row goes.
    const removable = guests.filter((x) => !fixed(x));
    const at = removable.indexOf(g);
    const after = removable[at + 1] ?? removable[at - 1] ?? null;
    focusAfterRemove.current = after ? addressKey(after.email) : null;
    onChange(guests.filter((x) => x !== g));
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // An input method's keys are its own: WebKit sends the Enter that ends a composition after it,
    // as key code 229 (the house guard of NewEventEditor and QuickCreatePopover).
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const typed = textRef.current;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const n = candidates.length;
        if (n === 0) return;
        e.preventDefault();
        const down = e.key === "ArrowDown";
        if (!showing) {
          setOpen(true);
          setActive(down ? 0 : n - 1);
        } else {
          setActive((a) => (down ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
        }
        return;
      }
      case "Enter":
        // Never the editor's: Enter here adds, or says why it can't.
        e.preventDefault();
        if (showing && active >= 0 && active < candidates.length) pick(candidates[active]);
        else if (typed.trim() !== "") commit(typed);
        return;
      case "Tab":
        // Added, then on to the next control: never trapped.
        if (typed.trim() !== "") commit(typed);
        return;
      case ",":
      case ";":
        if (isEmail(typed)) {
          e.preventDefault();
          commit(typed);
        }
        return;
      case "Escape":
        if (showing) {
          e.stopPropagation();
          setOpen(false);
          setActive(-1);
        } else if (typed !== "") {
          e.stopPropagation();
          setText("");
          reject(null);
        }
        return;
    }
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const pieces = splitAddresses(e.clipboardData.getData("text"));
    const good = pieces.filter(isEmail);
    // Nothing to add: an ordinary paste (a name to search by, say).
    if (good.length === 0) return;
    e.preventDefault();
    add(good.map((email) => ({ email, name: null })));
    const rest = pieces.filter((p) => !isEmail(p));
    setText([textRef.current.trim(), ...rest].filter((p) => p !== "").join(" "));
    setOpen(false);
    setActive(-1);
  }

  function onBlur() {
    const typed = textRef.current;
    setOpen(false);
    setActive(-1);
    if (typed.trim() === "") reject(null);
    else commit(typed);
  }

  return (
    <fieldset
      className="flex min-w-0 flex-col gap-2"
      aria-describedby={summary ? summaryId : undefined}
    >
      <legend className="text-sm text-ink2">{say("Guests")}</legend>
      {summary && (
        <p id={summaryId} className="text-xs text-ink3">
          {summary}
        </p>
      )}
      <Input
        ref={boxRef}
        value={text}
        disabled={locked}
        aria-label={say("Add guests")}
        placeholder={say("Add guests")}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={listId}
        aria-activedescendant={showing && active >= 0 ? optionId(active) : undefined}
        aria-invalid={rejected !== null ? true : undefined}
        aria-describedby={rejected !== null ? rejectId : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(-1);
          if (e.target.value.trim() === "") reject(null);
        }}
        onFocus={() => {
          onAsk?.();
          setOpen(true);
        }}
        // Closed with Escape or a pick, it opens again on a press.
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={onBlur}
      />
      {/* In flow under the box. Always in the tree, so the box's `aria-controls` names it. */}
      <ul
        role="listbox"
        id={listId}
        aria-label={say("Suggestions")}
        hidden={!showing}
        className="rounded-[var(--radius-sm)] border border-ink4 py-1"
      >
        {candidates.map((s, i) => (
          <li
            key={s.email}
            id={optionId(i)}
            role="option"
            aria-selected={showing && i === active}
            // A press adds it without taking focus from the box.
            onMouseDown={(e) => {
              e.preventDefault();
              pick(s);
            }}
            onMouseMove={() => setActive(i)}
            className={`cursor-pointer px-2 py-1 ${
              showing && i === active ? "bg-accent-soft" : "hover:bg-surface"
            }`}
          >
            <span className="block truncate text-sm text-ink2">{s.name ?? s.email}</span>
            {(s.name || s.detail) && (
              <span className="block truncate text-xs text-ink3">
                {[s.name && s.email, s.detail].filter(Boolean).join(" · ")}
              </span>
            )}
          </li>
        ))}
      </ul>
      {rejected !== null && (
        // A pasted link is one long word: it wraps rather than pushing the editor sideways.
        <p id={rejectId} className="break-words text-xs text-st-due">
          {problemText({ kind: "bad_guest", email: rejected })}
        </p>
      )}
      {/* Always mounted, so "Already on the list." (or the editor's own line) is heard as it
          appears. */}
      <div role="status" className="text-xs text-ink3">
        {note ?? notice}
      </div>
      {guests.length > 0 && (
        <ul ref={listRef} aria-label={say("Guests")} className="flex flex-col gap-1">
          {guests.map((g) => {
            const who = g.name?.trim() || g.email;
            const said = responseLabel(g.response);
            return (
              <li key={addressKey(g.email)} className="flex min-w-0 items-center gap-2">
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="truncate text-sm text-ink2" title={g.email}>
                    {who}
                  </span>
                  {g.name?.trim() && <span className="truncate text-xs text-ink3">{g.email}</span>}
                  {/* A word, not a mark: an ✗ here read as this row's own remove button. */}
                  {said && <span className="shrink-0 text-xs text-ink3">{said}</span>}
                  {(g.organizer || isOrganiser(g.email)) && (
                    <span className="shrink-0 text-xs text-ink3">{say("Organiser")}</span>
                  )}
                  {g.optional && fixed(g) && (
                    <span className="shrink-0 text-xs text-ink3">{say("Optional")}</span>
                  )}
                  {(g.room || isRoomAddress(g.email)) && (
                    <span className="shrink-0 text-xs text-ink3">{say("Room")}</span>
                  )}
                </span>
                {!fixed(g) && (
                  <>
                    {/* One name whatever its state, which aria-pressed carries (C12 critique
                        C2-L2). On screen it's filled when on, as the recurrence dialog's weekday
                        toggles are, and has an `--ink4` edge when off: the contrast floor a
                        control's edge needs. Off limits (Google cut the list short, or the field
                        is off), its words dim to `--ink4` and the fill gives way to the surface,
                        as the × beside it dims. */}
                    <button
                      type="button"
                      aria-pressed={g.optional}
                      aria-label={say("Optional, {who}", { who })}
                      disabled={locked}
                      onClick={() =>
                        onChange(guests.map((x) => (x === g ? { ...x, optional: !x.optional } : x)))
                      }
                      className={
                        g.optional
                          ? "inline-flex min-h-[var(--tap-min,24px)] shrink-0 items-center rounded-[var(--radius-sm)] bg-accent px-1.5 text-xs font-medium text-accent-ink shadow-[inset_0_0_0_1px_var(--ink4)] transition disabled:cursor-not-allowed disabled:bg-surface disabled:text-ink4"
                          : "inline-flex min-h-[var(--tap-min,24px)] shrink-0 items-center rounded-[var(--radius-sm)] px-1.5 text-xs text-ink2 shadow-[inset_0_0_0_1px_var(--ink4)] transition enabled:hover:text-ink disabled:cursor-not-allowed disabled:text-ink4"
                      }
                    >
                      {say("Optional")}
                    </button>
                    <IconButton
                      label={say("Remove {who}", { who })}
                      variant="subtle"
                      disabled={locked}
                      data-remove={addressKey(g.email)}
                      onClick={() => remove(g)}
                    >
                      ×
                    </IconButton>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* Outlook and iCloud have none an app can set, one by one. */}
      {!outlook && !icloud && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-xs text-ink3">{say("Guest permissions")}</legend>
          <span className="flex items-center gap-2 text-xs text-ink2">
            <input
              id={permId("modify")}
              type="checkbox"
              checked={perms.modify}
              disabled={locked}
              // As Google's: guests who may change the event may also invite others and see the list.
              onChange={(e) =>
                onPerms(
                  e.target.checked
                    ? { modify: true, invite_others: true, see_others: true }
                    : { ...perms, modify: false },
                )
              }
            />
            <label htmlFor={permId("modify")}>{say("Modify event")}</label>
          </span>
          {/* With Modify event on, the other two are on as far as guests go, whatever Google stored
            for them (a merge after a conflict, or a list set through Google's API, can hold them
            off): drawn checked, never as a locked, unchecked box. */}
          <span className="flex items-center gap-2 text-xs text-ink2">
            <input
              id={permId("invite_others")}
              type="checkbox"
              checked={perms.modify || perms.invite_others}
              disabled={locked || perms.modify}
              onChange={(e) => onPerms({ ...perms, invite_others: e.target.checked })}
            />
            <label htmlFor={permId("invite_others")}>{say("Invite others")}</label>
          </span>
          <span className="flex items-center gap-2 text-xs text-ink2">
            <input
              id={permId("see_others")}
              type="checkbox"
              checked={perms.modify || perms.see_others}
              disabled={locked || perms.modify}
              onChange={(e) => onPerms({ ...perms, see_others: e.target.checked })}
            />
            <label htmlFor={permId("see_others")}>{say("See guest list")}</label>
          </span>
        </fieldset>
      )}
      {omitted && <p className="text-xs text-ink3">{worded(CUT_SHORT)}</p>}
    </fieldset>
  );
}
