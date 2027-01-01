// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own list of the flights, trains and stays in the person's calendars, and in their mail once they press
// the button for it or tick that it always should, for a mod that asked for it (`ui.pickBookings`). The person ticks some and presses the button, and only then is the mod told, of the
// ticked ones alone. It is told nothing when the window is closed.
//
// As with the repeating events (PickEventsWindow.tsx), the mod's frame never sees any of this: PM reads the
// events (`mod_bookings`), and Rust reads the ticked ones again before it hands them over
// (`mod_hand_bookings`, and `mail_hand_bookings` with some of the mail's, INVARIANTS.md I-47). The mod chose when this window appeared, so its button waits a moment (`useHold`).
//
// What the mod says it has already stands apart, folded, and is never ticked by "Tick all" (`have`).

import { useEffect, useMemo, useRef, useState } from "react";

import { todayIso } from "../../lib/dateField";
import { formatDateOnly, formatHM, formatNumber } from "../../lib/format";
import { mailHandBookings, modBookings, modHandBookings } from "../../lib/ipc";
import type { BookingHad, ModBooking } from "../../lib/modsTypes";
import { useHold } from "../mapData/useHold";
import { Button, Callout, Collapsible, Dialog, Input } from "../ui";
import { linesHad, linesOf, type Line } from "./bookingLines";
import { BOOKINGS_MAX, type ModSource } from "./modPageHooks";
import { modText } from "./modText";
import { RunHint, TickRow } from "./TickRow";
import { useMailBookings, type MailBookings } from "./useMailBookings";
import { useTickRun, type TickRun } from "../../kit/lib/useTickRun";
import { say, sayCount } from "../../kit/lib/words";

/** From how many on the list can be searched. */
const SEARCH_FROM = 10;

const KINDS: Record<ModBooking["kind"], string> = {
  flight: say("Flight"),
  train: say("Train"),
  stay: say("Stay"),
};

/** "Flight, 11-09-2026 at 09:00, London LHR", and where PM has it from. */
function about({ kind, from, to, place, source }: Line): string {
  const day = formatDateOnly(from.day);
  const when =
    kind === "stay"
      ? say("{day} to {day2}", { day, day2: formatDateOnly(to.day) })
      : from.time === null
        ? day
        : say("{day} at {time}", { day, time: formatHM(from.time) });
  const where = place === null ? [] : [place];
  return [KINDS[kind], when, ...where, source].join(" · ");
}

export function PickBookingsWindow({
  from,
  session,
  have,
  onClose,
}: {
  from: ModSource;
  /** The frame that asked, which is the one that is told. */
  session: string;
  /** What the mod has already. */
  have: readonly BookingHad[];
  onClose: () => void;
}) {
  const name = modText(from.name);
  const [found, setFound] = useState<ModBooking[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [handing, setHanding] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true);
  const mail = useMailBookings();

  useEffect(() => {
    alive.current = true;
    modBookings().then(
      (all) => {
        if (alive.current) setFound(all);
      },
      (e: unknown) => {
        if (alive.current) setWrong(String(e));
      },
    );
    return () => {
      alive.current = false;
    };
  }, []);

  const mailed = mail.look?.found;
  const all = useMemo(() => linesOf(found ?? [], mailed ?? []), [found, mailed]);
  const had = useMemo(() => linesHad(all, have), [all, have]);
  const fits = useMemo(() => {
    const words = search.trim().toLowerCase();
    return all.filter((b) =>
      `${b.title} ${b.place ?? ""} ${b.from.day.slice(0, 4)}`.toLowerCase().includes(words),
    );
  }, [all, search]);
  const shown = fits.filter((line) => !had.has(line));
  const today = todayIso();
  // The next one first, and of what is over the last.
  const groups: [string, Line[]][] = [
    [say("Coming up"), shown.filter((b) => b.to.day >= today).reverse()],
    [say("Earlier"), shown.filter((b) => b.to.day < today)],
  ];
  const again = fits.filter((line) => had.has(line));

  const isTicked = (line: Line) => line.keys.some((key) => ticked.has(key));
  const put = (lines: readonly Line[], on: boolean) =>
    setTicked((was) => {
      const now = new Set(was);
      for (const key of lines.flatMap((line) => line.keys)) {
        if (on) now.add(key);
        else now.delete(key);
      }
      return now;
    });
  const { tick } = useTickRun([...groups.flatMap(([, of]) => of), ...again], put);
  const allTicked = shown.length > 0 && shown.every(isTicked);
  const chosen = all.filter(isTicked);

  const held = useHold(found !== null);
  const tooMany = chosen.length > BOOKINGS_MAX;

  async function hand() {
    setHanding(true);
    setWrong(null);
    try {
      const idsOf = (of: Line["of"]) => chosen.filter((b) => b.of === of).map((b) => b.id);
      const [events, mails] = [idsOf("calendar"), idsOf("mail")];
      // Somebody who shares the vault has the calendars but not its owner's mail, nor that command.
      const told =
        mails.length === 0
          ? await modHandBookings(session, events)
          : await mailHandBookings(session, events, mails);
      if (told) {
        onClose();
        return;
      }
      if (alive.current)
        setWrong(say("{name} isn't open any more. Open its tab and ask again.", { name }));
    } catch (e) {
      if (alive.current) setWrong(String(e));
    }
    if (alive.current) setHanding(false);
  }

  return (
    <Dialog
      open
      chrome="bar"
      widthClassName="max-w-lg"
      title={say("Choose flights, trains and stays")}
      closeLabel={say("Cancel")}
      onClose={onClose}
      footer={
        <Button
          variant="primary"
          disabled={held || handing || chosen.length === 0 || tooMany}
          onClick={() => void hand()}
        >
          {chosen.length === 0
            ? say("Hand over")
            : say("Hand over {n}", { n: formatNumber(chosen.length) })}
        </Button>
      }
    >
      <p className="text-sm text-ink2">
        {say(
          "PM looks for them in your calendars, and in your mail if you like. {name} gets only the ones you tick here: what it is called, its place, and its days and times. Out of a mail it also gets the number and the booking reference, and nothing else.",
          { name },
        )}
      </p>
      <FromMail mail={mail} />
      {wrong && (
        <Callout tone="danger" className="mt-3">
          {wrong}
        </Callout>
      )}
      {found === null && !wrong && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("Looking through your calendars…")}
        </p>
      )}
      {found?.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say(
            "PM found none in your calendars. It looks in the calendars you connected in Settings, under Connectors, for events that Gmail made from a booking, and for titles such as “Flight to Rome”.",
          )}
        </p>
      )}
      {all.length >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label={say("Search by title, place or year")}
          placeholder={say("Search by title, place or year")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mt-4 w-full px-3 py-1.5 text-sm"
        />
      )}
      {all.length > 0 && fits.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("None of them has those words.")}
        </p>
      )}
      {fits.length > 0 && shown.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("Everything here is in {name} already.", { name })}
        </p>
      )}
      {shown.length > 1 && (
        <Button
          size="sm"
          variant="tertiary"
          className="mt-3"
          onClick={() => put(shown, !allTicked)}
        >
          {allTicked
            ? say("Untick all of these")
            : say("Tick all {n}", { n: formatNumber(shown.length) })}
        </Button>
      )}
      <RunHint of={shown.length} />
      {groups.map(
        ([title, of]) =>
          of.length > 0 && (
            <section key={title} aria-label={title} className="mt-4">
              <h3 className="text-xs font-medium text-ink2">{title}</h3>
              <Rows of={of} isTicked={isTicked} tick={tick} />
            </section>
          ),
      )}
      {again.length > 0 && (
        <Collapsible
          className="mt-4"
          defaultOpen={false}
          title={say("In {name} already", { name })}
          meta={formatNumber(again.length)}
        >
          <Rows of={again} isTicked={isTicked} tick={tick} />
        </Collapsible>
      )}
      {tooMany && (
        <p role="status" className="mt-3 text-sm text-ink3">
          {say(
            "That is more than {bookingsmax} in one go. Untick some, and ask again for the rest.",
            { bookingsmax: BOOKINGS_MAX },
          )}
        </p>
      )}
    </Dialog>
  );
}

function Rows({
  of,
  isTicked,
  tick,
}: {
  of: readonly Line[];
  isTicked: (line: Line) => boolean;
  tick: TickRun<Line>["tick"];
}) {
  return (
    <ul className="mt-1 divide-y divide-border">
      {of.map((b) => (
        <TickRow
          key={b.keys[0]}
          checked={isTicked(b)}
          onTick={(e, on) => tick(e, b, on)}
          title={b.title}
          about={about(b)}
        />
      ))}
    </ul>
  );
}

/** The button for the mail, how far PM is, and what came of it. */
function FromMail({
  mail: { look, looking, stopped, wrong, always, start, stop, setAlways },
}: {
  mail: MailBookings;
}) {
  const isOver = look !== null && look.looked >= look.of;
  const tried = look !== null || wrong !== null;
  return (
    <section aria-label={say("Your mail")} className="mt-4 space-y-2 text-sm text-ink3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {looking ? (
          <Button size="sm" onClick={stop}>
            {say("Stop")}
          </Button>
        ) : (
          (!isOver || stopped.length > 0) && (
            <Button size="sm" onClick={start}>
              {!tried
                ? say("Look in your mail too")
                : wrong !== null || stopped.length > 0
                  ? say("Try again")
                  : say("Look further back")}
            </Button>
          )
        )}
        <span role="status">{progress(look, looking)}</span>
      </div>
      <label className="flex w-fit cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={always}
          onChange={(e) => setAlways(e.target.checked)}
          className="accent-[var(--accent)]"
        />
        {say("Look in my mail each time this list opens")}
      </label>
      {wrong !== null && <Callout tone="danger">{wrong}</Callout>}
      {stopped.map(({ source, account, why }) => (
        <Callout key={source} tone="warning">
          {account}: {why}
        </Callout>
      ))}
      {look !== null && !looking && look.of > 0 && (
        <p>
          {say(
            "PM finds a booking where the airline, hotel or booking site wrote it into the mail for machines to read. Many do, but not all of them.",
          )}
        </p>
      )}
    </section>
  );
}

function progress(look: MailBookings["look"], looking: boolean): string {
  if (look === null) return looking ? say("Looking through your mail…") : "";
  const { found, looked, of, has_mail } = look;
  if (!has_mail) return say("No mail is connected. You can do that in Settings, under Connectors.");
  if (of === 0) return say("PM found no mail that looks like a booking.");
  const bookings = sayCount(found.length, "{n} booking", "{n} bookings", {
    n: formatNumber(found.length),
  });
  const values = { bookings, n: formatNumber(of), looked: formatNumber(looked) };
  if (looking)
    return sayCount(
      of,
      "Looked into {looked} of the {n} mail that looks like one, {bookings} found…",
      "Looked into {looked} of the {n} mails that look like one, {bookings} found…",
      values,
    );
  if (looked >= of)
    return sayCount(
      of,
      "{bookings} found in the {n} mail that looks like one.",
      "{bookings} found in the {n} mails that look like one.",
      values,
    );
  return say("{bookings} found in {looked} of the {n} mails that look like one.", values);
}
