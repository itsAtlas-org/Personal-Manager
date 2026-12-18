// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One button with a second, narrow part at its right end: the main part does the usual thing, the ▾
// part opens a short list of the others. One filled shape with a hairline between the parts, at the
// "bar" height, so it stands level with the switches it sits beside.
//
// The list is the shared `Popover` with plain buttons in it (as the Runway's Move… menu), which closes
// on a pick. It escapes clipping, so it is clamped inside the window and drawn over whatever is under
// the bar. From the keyboard: Enter or ↓ on the arrow opens it on its first row, ↑ and ↓ walk the
// rows, Tab carries on past it, and Escape closes it with focus back on the arrow.
//
// Its parts are its own <button>s rather than two `Button`s: each has one rounded end, and `cn()` can't
// take a corner off a class list that already rounds all four. In Terminal one pair of brackets goes
// round both, so it still reads as one control.

import { useEffect, useId, useRef, type KeyboardEvent, type Ref, type RefObject } from "react";
import { useTheme } from "../../theme";
import { ChevronDownIcon } from "./ActionIcons";
import { intoPanel, outOfPanel, panelStops } from "./panelKeys";
import { cn } from "./cn";
import { Popover } from "./Popover";
import { Tooltip } from "./Tooltip";

export interface SplitButtonRow {
  id: string;
  label: string;
  onSelect: () => void;
  /** Its key, drawn at the right ("⇧C"), and the same for a screen reader (`aria-keyshortcuts`). */
  hint?: string;
  shortcuts?: string;
  /** Why it can't be chosen now. It stays in its place, focusable, and says this under its name. */
  reason?: string | null;
  /** A rule above it. */
  separated?: boolean;
  help?: string;
}

export interface SplitButtonProps {
  /** The name of the two parts together. */
  label: string;
  /** The main part. */
  main: {
    label: string;
    /** The longest label this button takes in other places, when it changes with what's on screen: room
     *  is kept for it, so the controls before it on the bar don't move when the label does. */
    widest?: string;
    onClick: () => void;
    tip: string;
    shortcuts?: string;
    /** It can't act now: greyed and marked, yet focusable and still clickable, so `onClick` can say why. */
    unavailable?: boolean;
    describedBy?: string;
  };
  mainRef?: Ref<HTMLButtonElement>;
  /** The arrow's name, and the list's. */
  menuLabel: string;
  /** What the arrow lists. None: no arrow, and the main part is a plain button. */
  rows: readonly SplitButtonRow[];
  help?: string;
}

// The same floor, padding and type as Button's `bar` (SplitButton.test.tsx pins it).
const BAR = "min-h-[calc(max(var(--tap-min,24px),1.5rem)_+_0.25rem_+_2px)] py-1.5 text-xs";
// The focus ring is drawn inside each part (`!`: the global ring is unlayered and outranks a utility), or
// the one part's outside edge would be painted over its neighbour at the joint, where it can't be seen.
const PART =
  "inline-flex min-w-[var(--tap-min,24px)] items-center justify-center gap-1.5 whitespace-nowrap font-semibold transition focus-visible:-outline-offset-3!";
// Hover is the group's, so both parts lighten together and the joint never shows as a step in tone.
const FILLED_BASE = "bg-accent text-accent-ink focus-visible:outline-accent-ink!";
const FILLED_TONE = "group-hover/split:brightness-105 active:brightness-95";
const FILLED = cn(FILLED_BASE, FILLED_TONE);
// Its edge is an inset shadow, which takes no room, so the button is the same size either way. A
// click on it still explains why it can't act, so the pointer is a pointer, not a "no" sign.
const UNAVAILABLE = "bg-surface text-ink4 shadow-[inset_0_0_0_1px_var(--border2)]";
// The arrow beside it stays live, so it keeps the neutral surface of the whole and says so with a darker
// mark, rather than one half being grey and the other orange. Its left edge is the main part's right.
// While its list is open it is a step darker, and the hover and press tones are left off then: a pointer
// still resting on it from the click would otherwise lighten it, and `cn()` can't make one of two
// conflicting classes win.
const ARROW_EDGE = "border-l border-[color-mix(in_oklab,var(--accent-ink)_35%,transparent)]";
const ARROW_OPEN = "brightness-90";
const ARROW_ALONE =
  "bg-surface text-ink2 shadow-[inset_0_1px_0_var(--border2),inset_0_-1px_0_var(--border2),inset_-1px_0_0_var(--border2)] group-hover/split:text-ink";

export function SplitButton({ label, main, mainRef, menuLabel, rows, help }: SplitButtonProps) {
  const { system } = useTheme();
  const terminal = system === "terminal";
  const arrowRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Opened from the keyboard, the list takes focus; opened by the pointer, the arrow keeps it.
  const byKeyboard = useRef(false);
  const split = rows.length > 0;

  return (
    <Popover
      align="left"
      escapeClipping
      ariaLabel={menuLabel}
      rootClassName="inline-flex"
      // `!` because the popover's own floor (15rem) is wider than a few short names need, and near the
      // window's edge would push the list off the button it belongs to.
      panelClassName="min-w-48! max-w-60"
      trigger={({ open, toggle }) => (
        <div
          role="group"
          aria-label={label}
          data-help={help}
          // Never the start of a new event's drag, wherever it's drawn (useCalendarGesture).
          data-no-create=""
          className="group/split inline-flex items-stretch"
        >
          <Tooltip label={main.tip} placement="below">
            <button
              ref={mainRef}
              type="button"
              data-variant="primary"
              aria-disabled={main.unavailable || undefined}
              aria-describedby={main.describedBy}
              aria-keyshortcuts={main.shortcuts}
              className={cn(
                PART,
                BAR,
                "px-2.5",
                split ? "rounded-l-[var(--radius-sm)]" : "rounded-[var(--radius-sm)]",
                terminal && "font-mono",
                main.unavailable ? UNAVAILABLE : FILLED,
              )}
              onClick={() => {
                // A press here is inside the popover's own root, so it doesn't close the list itself.
                if (open) toggle();
                main.onClick();
              }}
            >
              {terminal && <span aria-hidden="true">[&nbsp;</span>}
              <span className="grid">
                <span className="col-start-1 row-start-1">{main.label}</span>
                {main.widest && (
                  <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                    {main.widest}
                  </span>
                )}
              </span>
              {terminal && !split && <span aria-hidden="true">&nbsp;]</span>}
            </button>
          </Tooltip>
          {split && (
            <Tooltip label={menuLabel} placement="below">
              <button
                ref={arrowRef}
                type="button"
                aria-label={menuLabel}
                // No aria-haspopup: "true" announces a menu, and the list is a group of buttons.
                aria-expanded={open}
                className={cn(
                  PART,
                  BAR,
                  "rounded-r-[var(--radius-sm)] px-1.5",
                  terminal && "font-mono",
                  main.unavailable ? ARROW_ALONE : cn(ARROW_EDGE, FILLED_BASE),
                  open ? ARROW_OPEN : !main.unavailable && FILLED_TONE,
                )}
                onClick={(e) => {
                  // WebKit doesn't focus a button it is clicked on, and Escape gives focus back to
                  // whatever had it when the list opened.
                  e.currentTarget.focus();
                  byKeyboard.current = e.detail === 0;
                  toggle();
                }}
                onKeyDown={(e) => {
                  if (open) {
                    intoPanel(e, panelRef.current);
                  } else if (e.key === "ArrowDown") {
                    // The usual key to open a split or menu button, on its first row.
                    e.preventDefault();
                    byKeyboard.current = true;
                    toggle();
                  }
                }}
              >
                <ChevronDownIcon />
                {terminal && <span aria-hidden="true">&nbsp;]</span>}
              </button>
            </Tooltip>
          )}
        </div>
      )}
    >
      {({ close }) => (
        <Rows
          rows={rows}
          panelRef={panelRef}
          focusFirst={byKeyboard.current}
          onKeyDown={(e) => outOfPanel(e, panelRef.current, arrowRef.current, close)}
          onPick={(row) => {
            close();
            // The row goes with the list, and what it opens gives focus back to what had it: the arrow.
            arrowRef.current?.focus();
            row.onSelect();
          }}
        />
      )}
    </Popover>
  );
}

function Rows({
  rows,
  panelRef,
  focusFirst,
  onKeyDown,
  onPick,
}: {
  rows: readonly SplitButtonRow[];
  panelRef: RefObject<HTMLDivElement | null>;
  focusFirst: boolean;
  onKeyDown: (e: KeyboardEvent) => void;
  onPick: (row: SplitButtonRow) => void;
}) {
  const ids = useId();
  useEffect(() => {
    if (!focusFirst) return;
    // The popover is hidden while it measures itself, and nothing hidden takes focus, so try again on the
    // next frames until it does. One is enough, or two with Reduce motion on: its near-zero transition
    // holds the old `visibility` for a frame more.
    let frame = 0;
    let left = 5;
    const focus = () => {
      const first = panelStops(panelRef.current)[0];
      first?.focus();
      if (first && document.activeElement !== first && left-- > 0) {
        frame = requestAnimationFrame(focus);
      }
    };
    focus();
    return () => cancelAnimationFrame(frame);
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={panelRef}
      className="flex flex-col"
      onKeyDown={(e) => {
        const stops = panelStops(panelRef.current);
        const at = stops.indexOf(e.target as HTMLElement);
        const to =
          e.key === "ArrowDown"
            ? (at + 1) % stops.length
            : e.key === "ArrowUp"
              ? (at - 1 + stops.length) % stops.length
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? stops.length - 1
                  : null;
        if (to === null || at < 0) {
          onKeyDown(e);
          return;
        }
        e.preventDefault();
        stops[to].focus();
      }}
    >
      {rows.map((row, i) => {
        const reason = row.reason ?? null;
        // Two rows stopped by the same thing say it once; the second is described by the first's line.
        const says = reason === null ? -1 : rows.findIndex((r) => r.reason === reason);
        return (
          <div key={row.id} data-help={row.help}>
            {row.separated && i > 0 && <div className="my-1 border-t border-rule" />}
            <button
              type="button"
              aria-disabled={reason !== null || undefined}
              aria-describedby={reason !== null ? `${ids}-${says}` : undefined}
              aria-keyshortcuts={row.shortcuts}
              className={cn(
                "flex min-h-[var(--tap-min,24px)] w-full items-center justify-between gap-6 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs",
                reason !== null
                  ? "cursor-not-allowed text-ink4"
                  : "text-ink2 hover:bg-surface hover:text-ink",
              )}
              onClick={() => {
                if (reason === null) onPick(row);
              }}
            >
              {row.label}
              {/* In the words' own font, not the mono one: at this size its ⇧ is a thin box. */}
              {row.hint && (
                <span aria-hidden="true" className="text-[0.6875rem] text-ink4">
                  {row.hint}
                </span>
              )}
            </button>
            {reason !== null && says === i && (
              <p id={`${ids}-${i}`} className="px-2.5 pb-1.5 text-[0.6875rem] text-ink3">
                {reason}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
