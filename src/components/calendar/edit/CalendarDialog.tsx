// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A calendar itself (#1724): a new one on a Google account, the name, colour and sharing of one that account
// owns, or the colour alone of any other calendar. Google wants a permission of its own for this, so the
// first time the window asks for it, for this one account, and says what it is for; until then nothing else
// is in it. The other services need no more than editing does.
//
// The name and the colour are saved with the button. Who sees the calendar is changed line by line, and
// never without a yes to a sentence that says who gets to see what, because somebody else is told. What is
// listed is always Google's own answer. Deleting a calendar is left to Google Calendar.

import { useEffect, useId, useRef, useState } from "react";
import { allowManagingCalendars } from "../../../lib/ipc";
import { isEmail } from "../../../lib/calendarEdit/guests";
import {
  ACCESS,
  accessOf,
  accessText,
  coloursFor,
  colourText,
  roleText,
  shareText,
  whoText,
  type Managed,
  type Pick,
} from "../../../lib/calendarEdit/manage";
import { said } from "../../../lib/said";
import type { CalendarAccess, CalendarShared } from "../../../lib/types";
import { say, sayWith } from "../../../kit/lib/words";
import { useTheme } from "../../../theme";
import { SignInWait } from "../../SignInWait";
import { Button, Callout, cn, Dialog, Field, IconButton, Input, Select } from "../../ui";
import { changeCalendar, letSee, makeCalendar, stopSeeing, whoSees } from "./useEventWrites";

interface Props {
  what: Managed;
  /** PM has the permission for this on the account already; only Google has one. */
  allowed: boolean;
  /** It has it now: the calendars are read again. */
  onAllowed: () => void;
  onClose: () => void;
}

const message = (e: unknown) => said(e instanceof Error ? e.message : String(e));

/** The longest name Google is sent (`manage::MAX_NAME`). */
const MAX_NAME = 200;

const SETTINGS = "https://calendar.google.com/calendar/r/settings";

export function CalendarDialog({ what, allowed: had, onAllowed, onClose }: Props) {
  const { account, calendar } = what;
  const email = account.email ?? "";
  const whole = what.only !== "colour";
  const [allowed, setAllowed] = useState(had || account.provider !== "google");
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState(calendar?.name ?? "");
  const { colorblind } = useTheme();
  const offered = coloursFor(account.provider);
  const shown = calendar?.color?.toLowerCase() ?? null;
  const now = offered.find((c) => c.hex === shown)?.value ?? shown;
  const [colour, setColour] = useState(now);
  const [saving, setSaving] = useState(false);
  /** A change of who sees it is on its way. */
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The sign-in waited for. One given up on may still come back, and then counts for nothing here.
  const asked = useRef(0);

  const ask = async () => {
    const turn = ++asked.current;
    setError(null);
    setAsking(true);
    try {
      await allowManagingCalendars(email);
      onAllowed();
      if (alive.current) setAllowed(true);
    } catch (e) {
      if (alive.current && turn === asked.current) setError(message(e));
    } finally {
      if (alive.current && turn === asked.current) setAsking(false);
    }
  };

  const typed = name.trim();
  const renamed = typed !== (calendar?.name ?? "");
  const recoloured = colour !== now;
  const ready = typed !== "" && (!calendar || renamed || recoloured) && !saving && !sharing;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      if (calendar)
        await changeCalendar(calendar.id, renamed ? typed : null, recoloured ? colour : null);
      else await makeCalendar(account.id, typed, colour);
      if (alive.current) onClose();
    } catch (e) {
      if (!alive.current) return;
      setError(message(e));
      setSaving(false);
    }
  };

  const busy = saving || sharing;
  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      closeDisabled={busy}
      chrome="bar"
      title={
        !calendar
          ? say("New calendar")
          : whole
            ? say("Calendar settings")
            : say("Colour of the calendar")
      }
      subtitle={calendar ? [calendar.name, email].filter(Boolean).join(" · ") : email}
      widthClassName="max-w-lg"
      footer={
        allowed ? (
          <Button variant="primary" disabled={!ready} onClick={() => void save()}>
            {saving
              ? calendar
                ? say("Saving…")
                : say("Creating…")
              : calendar
                ? say("Save")
                : say("Create calendar")}
          </Button>
        ) : asking ? undefined : (
          <Button variant="primary" onClick={() => void ask()}>
            {say("Ask Google…")}
          </Button>
        )
      }
    >
      <div className="space-y-4 text-sm text-ink" data-help="calendar-manage">
        {!allowed &&
          (asking ? (
            <SignInWait
              label="Google Calendar"
              provider="Google"
              onCancel={() => {
                asked.current++;
                setAsking(false);
              }}
            />
          ) : (
            <div className="space-y-2">
              <p>
                {say(
                  "To make calendars, change their name or colour and share them, PM needs another permission from Google for this account.",
                )}
              </p>
              <p className="text-ink3">
                {say(
                  "Leave every box on Google's page ticked. If you say no, editing events goes on as before. PM asks you again each time before it shares anything, and never deletes a calendar.",
                )}
              </p>
            </div>
          ))}
        {allowed && (
          <>
            {whole && (
              <Field label={say("Name")}>
                {(control) => (
                  <Input
                    {...control}
                    autoFocus
                    value={name}
                    maxLength={MAX_NAME}
                    disabled={saving}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
                    }}
                  />
                )}
              </Field>
            )}
            <Colours
              offered={offered}
              now={now ? { value: now, hex: shown } : null}
              value={colour}
              disabled={saving}
              unset={calendar ? say("PM picks one") : say("Google picks one")}
              hint={colourText(account, calendar)}
              hidden={colorblind}
              onChange={setColour}
            />
            {whole && calendar && (
              <Sharing
                id={calendar.id}
                name={calendar.name}
                disabled={saving}
                onBusy={(on) => alive.current && setSharing(on)}
              />
            )}
            {whole && calendar && (
              <p className="text-xs text-ink3">
                {sayWith(
                  "Deleting a calendar and making somebody its owner are done in <link>Google Calendar's settings</link>.",
                  {
                    link: (c) => (
                      <a
                        href={SETTINGS}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent-text underline"
                      >
                        {c}
                      </a>
                    ),
                  },
                )}
              </p>
            )}
          </>
        )}
        {error && (
          <Callout tone="danger" live>
            {error}
          </Callout>
        )}
      </div>
    </Dialog>
  );
}

/** The colour: what the calendar has now (or that it has none), then the ones to pick. */
function Colours({
  offered,
  now,
  value,
  disabled,
  unset,
  hint,
  hidden,
  onChange,
}: {
  offered: Pick[];
  now: { value: string; hex: string | null } | null;
  value: string | null;
  disabled: boolean;
  /** What having none is called. */
  unset: string;
  /** Where else it shows. */
  hint: string;
  /** The colour-blind palette is on, so PM itself shows none of these. */
  hidden: boolean;
  onChange: (colour: string | null) => void;
}) {
  const group = useId();
  const first = now
    ? { ...now, name: say("Its colour now") }
    : { value: null, hex: null, name: unset };
  const items = offered.some((c) => c.value === now?.value) ? offered : [first, ...offered];
  const chosen = items.find((c) => c.value === value);
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="text-sm text-ink2">{say("Colour")}</legend>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        {items.map((c) => (
          <label key={c.value ?? "none"} title={c.name} className="cursor-pointer">
            <input
              type="radio"
              name={group}
              aria-label={c.name}
              checked={c.value === value}
              onChange={() => onChange(c.value)}
              className="peer sr-only"
            />
            <span
              aria-hidden
              style={{ background: c.hex ?? undefined }}
              className={cn(
                "m-1 block h-5 w-5 rounded-full shadow-[inset_0_0_0_1px_var(--ink4)] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-[var(--accent-text)]",
                c.value === value && "ring-2 ring-ink ring-offset-2 ring-offset-[var(--panel)]",
              )}
            />
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-ink3">
        {chosen && <span className="text-ink2">{chosen.name}. </span>}
        {hint}
      </p>
      {hidden && (
        <p className="mt-1 text-xs text-ink3">
          {say("PM shows its own colours while the colour-blind palette is on.")}
        </p>
      )}
    </fieldset>
  );
}

/** What the person is asked to say yes to. */
type Ask =
  | { kind: "share"; who: string; access: CalendarAccess; seen: string | null }
  | { kind: "stop"; line: CalendarShared };

/** Who sees the calendar. */
function Sharing({
  id,
  name,
  disabled,
  onBusy,
}: {
  id: string;
  name: string;
  disabled: boolean;
  onBusy: (on: boolean) => void;
}) {
  const [lines, setLines] = useState<CalendarShared[] | null>(null);
  const [turn, setTurn] = useState(0);
  const [who, setWho] = useState("");
  const [access, setAccess] = useState<CalendarAccess>("see");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    whoSees(id).then(
      (l) => current && setLines(l),
      (e) => current && setError(message(e)),
    );
    return () => {
      current = false;
    };
  }, [id, turn]);

  // The question takes the focus, so it is read out and Enter answers it.
  useEffect(() => {
    if (ask) yes.current?.focus();
  }, [ask]);

  const address = who.trim();
  const there = lines?.find((l) => l.who.toLowerCase() === address.toLowerCase()) ?? null;
  const off = disabled || busy || ask !== null;

  const put = (next: Ask) => {
    setError(null);
    setAsk(next);
  };
  const leave = () => {
    setAsk(null);
    // The button that asked may be gone or off, so focus goes to what is always there.
    setTimeout(() => field.current?.focus(), 0);
  };

  const go = async () => {
    if (!ask || busy) return;
    setBusy(true);
    onBusy(true);
    try {
      setLines(
        ask.kind === "share"
          ? await letSee(id, ask.who, ask.access, ask.seen)
          : await stopSeeing(id, ask.line),
      );
      if (ask.kind === "share") setWho("");
    } catch (e) {
      setError(message(e));
      // What was listed may not hold any more.
      whoSees(id).then(setLines, () => {});
    } finally {
      setBusy(false);
      onBusy(false);
      leave();
    }
  };

  return (
    <section aria-label={say("Who sees it")} className="space-y-2 border-t border-border pt-3">
      <h3 className="text-sm text-ink2">{say("Who sees it")}</h3>
      {!lines && !error && (
        <p role="status" className="text-xs text-ink3">
          {say("Asking Google…")}
        </p>
      )}
      {lines && (
        <ul className="max-h-48 divide-y divide-border overflow-y-auto">
          {lines.map((line) => (
            <Line
              key={line.id}
              line={line}
              off={off}
              onAccess={(next) =>
                put({ kind: "share", who: line.who, access: next, seen: line.role })
              }
              onStop={() => put({ kind: "stop", line })}
            />
          ))}
        </ul>
      )}
      {lines && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (off || !isEmail(address) || there) return;
            put({ kind: "share", who: address, access, seen: null });
          }}
        >
          <Input
            ref={field}
            type="email"
            value={who}
            disabled={disabled || busy}
            placeholder={say("Email address")}
            aria-label={say("Share with this email address")}
            onChange={(e) => {
              setWho(e.target.value);
              setAsk(null);
            }}
            className="min-w-0 flex-1 basis-48"
          />
          <Select
            compact
            value={access}
            disabled={off}
            aria-label={say("What they may do")}
            onChange={(e) => setAccess(e.target.value as CalendarAccess)}
          >
            {ACCESS.map((a) => (
              <option key={a} value={a}>
                {accessText(a)}
              </option>
            ))}
          </Select>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={off || !isEmail(address) || there !== null}
          >
            {say("Share…")}
          </Button>
          {there && !ask && (
            <p className="basis-full text-xs text-ink3">
              {say("That address is in the list already. Change it there.")}
            </p>
          )}
        </form>
      )}
      {ask && (
        <Callout tone="warning">
          <p>
            {ask.kind === "share"
              ? shareText(ask.who, name, ask.access)
              : say("{who} will no longer see {calendar}. Google doesn't tell them.", {
                  who: whoText(ask.line),
                  calendar: name,
                })}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button ref={yes} size="sm" variant="primary" disabled={busy} onClick={() => void go()}>
              {busy
                ? say("Asking Google…")
                : ask.kind === "stop"
                  ? say("Stop sharing")
                  : ask.seen
                    ? say("Change it")
                    : say("Share")}
            </Button>
            <Button size="sm" variant="tertiary" disabled={busy} onClick={leave}>
              {say("Cancel")}
            </Button>
          </div>
        </Callout>
      )}
      {error && (
        <Callout tone="danger" live>
          <p>{error}</p>
          {!lines && (
            <Button size="sm" variant="tertiary" onClick={() => setTurn((t) => t + 1)}>
              {say("Try again")}
            </Button>
          )}
        </Callout>
      )}
    </section>
  );
}

/** One line of the list. An owner's, and what PM can't name, are only shown. */
function Line({
  line,
  off,
  onAccess,
  onStop,
}: {
  line: CalendarShared;
  off: boolean;
  onAccess: (access: CalendarAccess) => void;
  onStop: () => void;
}) {
  const access = accessOf(line.role);
  const person = line.whom === "person" || line.whom === "group";
  const who = whoText(line);
  return (
    <li className="flex flex-wrap items-center gap-2 py-1">
      <span className="min-w-0 flex-1 basis-40 truncate" title={who}>
        {who}
      </span>
      {line.fixed || !person ? (
        <span className="text-xs text-ink3">{roleText(line.role)}</span>
      ) : (
        <Select
          compact
          value={access ?? ""}
          disabled={off}
          aria-label={say("What {who} may do", { who })}
          onChange={(e) => onAccess(e.target.value as CalendarAccess)}
        >
          {!access && (
            <option value="" disabled>
              {roleText(line.role)}
            </option>
          )}
          {ACCESS.map((a) => (
            <option key={a} value={a}>
              {accessText(a)}
            </option>
          ))}
        </Select>
      )}
      {!line.fixed && (
        <IconButton
          variant="danger"
          label={say("Stop sharing with {who}", { who })}
          disabled={off}
          onClick={onStop}
        >
          <span aria-hidden>✕</span>
        </IconButton>
      )}
    </li>
  );
}
