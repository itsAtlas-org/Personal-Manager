// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import {
  MISMATCH_DISMISSED_KEY,
  mismatchKey,
  readMismatchDismissed,
  writeMismatchDismissed,
  zoneNoticeText,
} from "../lib/timeZoneMode";
import {
  addHomeOfferDismissed,
  addZonePlan,
  drawnColumns,
  HOME_OFFER_DISMISSED_KEY,
  homeOffer,
  homeOfferKey,
  homeOfferText,
  readHomeOfferDismissed,
  type ZoneAddPlan,
} from "../lib/travelCheck";
import { cityOf } from "../lib/zoneLabel";
import { useOptionalUserTime } from "../theme";
import { Button, Callout, IconButton, Popover } from "./ui";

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
  const [dismissed, setDismissed] = useState(readMismatchDismissed);
  const [answered, setAnswered] = useState(readHomeOfferDismissed);
  // Put away or answered in another window (the main one or the pop-out): the `storage` event fires
  // in the OTHER windows of this origin, so this one hears about it and reads again.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === MISMATCH_DISMISSED_KEY) setDismissed(readMismatchDismissed());
      if (e.key === null || e.key === HOME_OFFER_DISMISSED_KEY)
        setAnswered(readHomeOfferDismissed());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const key = notice ? mismatchKey(notice) : null;
  const warning = notice && !(key && key === dismissed) ? notice : null;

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
      {warning && (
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
                Time zone settings
              </Button>
            )}
            {key && (
              <IconButton
                label="Dismiss"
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
        {plan.kind === "replace" ? (
          <Popover
            align="right"
            // Placed against the window and clamped to it, so a narrow pane or the pop-out never
            // runs the list off an edge (and it sits out of the strip's live region).
            escapeClipping
            ariaLabel="Replace an extra zone"
            trigger={({ toggle, open }) => (
              <Button variant="tertiary" size="sm" onClick={toggle} aria-expanded={open}>
                Replace an extra zone…
              </Button>
            )}
          >
            {({ close }) => (
              <ReplaceList
                choices={plan.choices}
                onPick={(z) => {
                  close();
                  onKeep(z);
                }}
              />
            )}
          </Popover>
        ) : (
          <Button variant="tertiary" size="sm" onClick={() => onKeep()}>
            Keep {cityOf(home)} time
          </Button>
        )}
        <Button variant="tertiary" size="sm" onClick={onNoThanks}>
          No thanks
        </Button>
      </span>
    </Callout>
  );
}

/** The visible extras to replace, one button each. Focus moves to the first as the list opens, so a
 *  keyboard reaches it (Escape hands focus back to "Replace an extra zone…", Popover's own). On the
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
            Replace {cityOf(z)}
          </Button>
        </li>
      ))}
    </ul>
  );
}
