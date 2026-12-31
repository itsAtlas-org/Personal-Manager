// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import {
  MISMATCH_DISMISSED_KEY,
  mismatchKey,
  readMismatchDismissed,
  writeMismatchDismissed,
  zoneNoticeText,
  type ZoneNotice as ZoneNoticeValue,
} from "../lib/timeZoneMode";
import {
  addHomeOfferDismissed,
  addZonePlan,
  drawnColumns,
  HOME_OFFER_DISMISSED_KEY,
  homeOffer,
  homeOfferKey,
  homeOfferText,
  legNoun,
  readHomeOfferDismissed,
  readTravelDismissed,
  TRAVEL_DISMISSED_KEY,
  travelDismissed,
  travelDismissKey,
  travelSourcesText,
  writeTravelDismissed,
  type ZoneAddPlan,
} from "../lib/travelCheck";
import { useNowTick } from "../lib/useNowTick";
import { zonesAgree } from "../lib/wallTime";
import { cityOf } from "../lib/zoneLabel";
import { useOptionalUserTime } from "../theme";
import { Button, Callout, IconButton, Popover } from "./ui";
import { say } from "../kit/lib/words";

/** What the strip needs to offer a time-zone column: the Calendar tab and the pop-out pass it (they
 *  own the saved zones and draw the columns); Focus doesn't, so it never offers one. */
export interface ExtraZoneControls {
  /** The whole saved list of extra zones, drawn or not. */
  saved: string[];
  /** This computer's zone (the grid's own column), or `null` when the webview can't name it. */
  local: string | null;
  /** The first connected Google account's primary calendar zone (`accountHomeZone`), `null` when
   *  there is none. */
  accountHome: string | null;
  /** Add `zone` as an extra column PM added itself (a trip extra), in place of `replace` when the
   *  person picked one. */
  onAdd: (zone: string, replace?: string) => void;
  /** The offer was answered and its line is about to go: move focus somewhere that stays, or it
   *  would fall to the page. */
  onAnswered?: () => void;
}

/**
 * The time-zone strip, on the Calendar and Focus tabs. Up to two lines, stacked.
 *
 * First, the warning, when the zones PM works in disagree (#1172): a Manual time zone that keeps
 * different clocks from this computer's (PM's "today" follows one, the calendar's times the other),
 * a zone Auto couldn't follow because PM doesn't know it yet, or a computer whose zone changed where
 * only a restart catches PM up. It says which part follows which zone, because not knowing was the
 * confusing part. The Manual line describes a choice, so it can be put away (✕), on this computer,
 * until either of its zones changes. The other two ask for something (a restart, a zone PM can't
 * follow yet), so they stay.
 *
 * Or, in the warning's place, the travel line (travel check §2): the calendar's flights say you are in
 * a zone whose clocks differ from this computer's. It says what to do (the computer's own setting,
 * so no "Time zone settings" here), with what told PM in its tooltip. "Not now" (✕) puts it away for
 * 12 hours on this computer, or until the zones or the flight change, and the Manual line it stood in
 * for shows again; "Not on this flight", offered while the flight is the only source, silences that
 * leg for good. Where extra columns are drawn
 * (`extraZones`), "Show {City} time too" adds the zone as a column PM added (a trip extra, which
 * takes itself away later), unless a column already keeps its clocks or the webview can't read it.
 *
 * Then, under it, the keep-home offer (travel check §3), where extra columns are drawn
 * (`extraZones`): this computer moved to another zone, so keep the home zone as an extra column? It
 * is an offer, not a warning, so it never takes a warning's place: both show, the warning first.
 *
 * The wording and the decisions are `lib/timeZoneMode.ts`'s and `lib/travelCheck.ts`'s; the state is
 * UserTimeContext's (the main window and the pop-out Calendar). `onOpenSettings` adds a way to the
 * time zone control.
 */
export function ZoneNotice({
  onOpenSettings,
  extraZones,
}: {
  onOpenSettings?: () => void;
  extraZones?: ExtraZoneControls;
}) {
  const time = useOptionalUserTime();
  const notice = time?.notice ?? null;
  // The travel line's "Not now" runs out after 12 hours, and its gap and day are worked out from
  // now, so the strip keeps its own minute tick.
  const now = useNowTick();
  const [dismissed, setDismissed] = useState(readMismatchDismissed);
  const [travelAway, setTravelAway] = useState(readTravelDismissed);
  const [answered, setAnswered] = useState(readHomeOfferDismissed);
  // Put away or answered in another window (the main one or the pop-out): the `storage` event fires
  // in the OTHER windows of this origin, so this one hears about it and reads again.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === MISMATCH_DISMISSED_KEY) setDismissed(readMismatchDismissed());
      if (e.key === null || e.key === TRAVEL_DISMISSED_KEY) setTravelAway(readTravelDismissed());
      if (e.key === null || e.key === HOME_OFFER_DISMISSED_KEY)
        setAnswered(readHomeOfferDismissed());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // The travel line put away with "Not now" isn't showing, so the line it replaced (Manual's own,
  // which says what PM's "today" follows) shows in its place, under its own ✕.
  const travelKey =
    notice?.kind === "travel" ? travelDismissKey(notice.finding, notice.device) : null;
  const travelPutAway = !!travelKey && travelDismissed(travelAway, travelKey, now.getTime());
  const shown = travelPutAway ? (time?.noticeUnderTravel ?? null) : notice;
  const key = shown ? mismatchKey(shown) : null;
  const warning = shown && !(key && key === dismissed) ? shown : null;
  // A button that takes its line away hands focus on first: to the zone row where columns are
  // drawn (`onAnswered`), else past the strip (`focusPast`), so it never falls to the page.
  const handOn = (from: Element) => {
    if (extraZones?.onAnswered) extraZones.onAnswered();
    else focusPast(from.closest("[data-zone-strip]"));
  };

  const change = time?.zoneChange ?? null;
  let offer: { home: string; next: string; plan: ZoneAddPlan } | null = null;
  if (extraZones && change) {
    const at = new Date();
    const drawn = drawnColumns(extraZones.saved, extraZones.local);
    const home = homeOffer({
      change,
      accountHome: extraZones.accountHome,
      drawn,
      dismissed: answered,
      at,
    });
    const plan = home ? addZonePlan(home, extraZones.saved, extraZones.local, at) : null;
    if (home && plan && plan.kind !== "none") offer = { home, next: change.next, plan };
  }

  if (!warning && !offer) return null;
  return (
    <>
      {warning?.kind === "travel" && travelKey && (
        <TravelLine
          notice={warning}
          now={now}
          extraZones={extraZones}
          onNotNow={(from) => {
            handOn(from);
            setTravelAway(writeTravelDismissed(travelKey, Date.now()));
          }}
          onNotThere={
            time && warning.finding.legId && !warning.finding.sources.includes("location")
              ? (from) => {
                  const legId = warning.finding.legId;
                  if (!legId) return;
                  handOn(from);
                  time.silenceLeg(legId);
                }
              : undefined
          }
        />
      )}
      {warning && warning.kind !== "travel" && (
        <Callout
          tone="info"
          variant="strip"
          size="md"
          // A restart or a refused zone appears while PM is open, so it is announced; a Manual
          // zone's line is there when the tab opens.
          live={warning.kind !== "mismatch"}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-ui"
          data-testid="zone-notice"
        >
          <span className="min-w-0">{zoneNoticeText(warning)}</span>
          <span className="flex shrink-0 items-center gap-1">
            {warning.kind !== "restart" && onOpenSettings && (
              <Button variant="tertiary" size="sm" onClick={onOpenSettings}>
                {say("Time zone settings")}
              </Button>
            )}
            {key && (
              <IconButton
                label={say("Dismiss")}
                variant="subtle"
                onClick={() => {
                  writeMismatchDismissed(key);
                  setDismissed(key);
                }}
              >
                ✕
              </IconButton>
            )}
          </span>
        </Callout>
      )}
      {offer && extraZones && time && (
        <HomeOffer
          home={offer.home}
          next={offer.next}
          plan={offer.plan}
          onKeep={(replace) => {
            extraZones.onAnswered?.();
            extraZones.onAdd(offer.home, replace);
            time.settleZoneChange();
          }}
          onNoThanks={() => {
            extraZones.onAnswered?.();
            const k = homeOfferKey(offer.home, offer.next);
            addHomeOfferDismissed(k);
            setAnswered((was) => [...was.filter((x) => x !== k), k]);
            time.settleZoneChange();
          }}
        />
      )}
    </>
  );
}

/** The keep-home line: Keep {Home} time (or, with both extra columns in use, a short list of the
 *  visible extras to replace) and No thanks. */
function HomeOffer({
  home,
  next,
  plan,
  onKeep,
  onNoThanks,
}: {
  home: string;
  next: string;
  plan: ZoneAddPlan;
  onKeep: (replace?: string) => void;
  onNoThanks: () => void;
}) {
  return (
    <Callout
      tone="info"
      variant="strip"
      size="md"
      // It appears when the computer's zone changes while PM is open, so it is announced, as the
      // restart line is.
      live
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-ui"
      data-testid="home-zone-offer"
    >
      <span className="min-w-0">{homeOfferText(next, home)}</span>
      {/* The buttons and the list they open aren't news: only the sentence is announced. */}
      <span className="flex shrink-0 items-center gap-1" aria-live="off">
        <AddZoneControl
          zone={home}
          plan={plan}
          label={say("Keep {home} time", { home: cityOf(home) })}
          onAdd={onKeep}
        />
        <Button variant="tertiary" size="sm" onClick={onNoThanks}>
          {say("No thanks")}
        </Button>
      </span>
    </Callout>
  );
}

/** The travel line (travel check §2.1): one sentence, what told PM in its tooltip, and its buttons. */
function TravelLine({
  notice,
  now,
  extraZones,
  onNotNow,
  onNotThere,
}: {
  notice: Extract<ZoneNoticeValue, { kind: "travel" }>;
  now: Date;
  extraZones?: ExtraZoneControls;
  /** Each gets the button pressed, to find the strip it leaves from. */
  onNotNow: (from: Element) => void;
  onNotThere?: (from: Element) => void;
}) {
  const { finding, device } = notice;
  const zone = finding.zone;
  // A column for the zone: only where columns are drawn, only when none already keeps its clocks
  // (the computer's own included), and only for a zone this webview can read, since a column of a
  // zone it can't format would be empty.
  const plan =
    extraZones && zonesAgree(zone, device, now) !== null
      ? addZonePlan(zone, extraZones.saved, extraZones.local, now)
      : null;
  const noun = finding.landed ? legNoun(finding.landed.kind) : say("flight");
  return (
    <Callout
      tone="info"
      variant="strip"
      size="md"
      // It appears while PM is open (a flight lands, a sync brings one in), so it is announced.
      live
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-ui"
      data-testid="zone-notice"
      data-help="zone-travel"
      data-zone-strip=""
    >
      <span className="min-w-0" title={travelSourcesText(finding)}>
        {zoneNoticeText(notice, now)}
      </span>
      <span className="flex shrink-0 items-center gap-1" aria-live="off">
        {plan && plan.kind !== "none" && extraZones && (
          <AddZoneControl
            zone={zone}
            plan={plan}
            label={say("Show {zone} time too", { zone: cityOf(zone) })}
            onAdd={(replace) => {
              extraZones.onAnswered?.();
              extraZones.onAdd(zone, replace);
            }}
          />
        )}
        {onNotThere && (
          <Button variant="tertiary" size="sm" onClick={(e) => onNotThere(e.currentTarget)}>
            {say("Not on this {noun}", { noun })}
          </Button>
        )}
        <IconButton
          label={say("Not now")}
          variant="subtle"
          onClick={(e) => onNotNow(e.currentTarget)}
        >
          ✕
        </IconButton>
      </span>
    </Callout>
  );
}

/** Adding `zone` as a column: one button for a free slot, or, with both extra columns in use,
 *  "Replace an extra zone with {City}…" opening the visible extras to pick from (nothing visible
 *  changes without a click). Shared by the keep-home offer and the travel line; the trigger names the
 *  zone it adds, so the two lines' triggers differ when both show. */
function AddZoneControl({
  zone,
  plan,
  label,
  onAdd,
}: {
  zone: string;
  plan: ZoneAddPlan;
  label: string;
  onAdd: (replace?: string) => void;
}) {
  if (plan.kind === "replace") {
    const replaceWith = say("Replace an extra zone with {zone}", { zone: cityOf(zone) });
    return (
      <Popover
        align="right"
        // Placed against the window and clamped to it, so a narrow pane or the pop-out never runs
        // the list off an edge (and it sits out of the strip's live region).
        escapeClipping
        ariaLabel={replaceWith}
        trigger={({ toggle, open }) => (
          <Button variant="tertiary" size="sm" onClick={toggle} aria-expanded={open}>
            {replaceWith}…
          </Button>
        )}
      >
        {({ close }) => (
          <ReplaceList
            choices={plan.choices}
            onPick={(z) => {
              close();
              onAdd(z);
            }}
          />
        )}
      </Popover>
    );
  }
  return (
    <Button variant="tertiary" size="sm" onClick={() => onAdd()}>
      {label}
    </Button>
  );
}

/** What can take focus. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focus the first control after `strip` in the page (on Focus or the Calendar's Month, the view's
 *  first control under the strip), else the last one before it: where a keyboard goes on from a
 *  line that is about to go. */
function focusPast(strip: Element | null): void {
  if (!strip) return;
  const others = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !strip.contains(el),
  );
  const after = others.find(
    (el) => strip.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  const before = others.filter(
    (el) => strip.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING,
  );
  (after ?? before[before.length - 1])?.focus();
}

/** The visible extras to replace, one button each. Focus moves to the first as the list opens, so a
 *  keyboard reaches it (Escape hands focus back to the "Replace an extra zone with {City}…" trigger, Popover's own). On the
 *  next frame: the panel escapes to the page and is invisible until Popover has measured and placed
 *  it, and an invisible button can't take focus. */
function ReplaceList({ choices, onPick }: { choices: string[]; onPick: (zone: string) => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => first.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <ul className="space-y-0.5 p-1">
      {choices.map((z, i) => (
        <li key={z}>
          <Button
            ref={i === 0 ? first : undefined}
            variant="tertiary"
            size="sm"
            title={z}
            onClick={() => onPick(z)}
          >
            {say("Replace {z}", { z: cityOf(z) })}
          </Button>
        </li>
      ))}
    </ul>
  );
}
