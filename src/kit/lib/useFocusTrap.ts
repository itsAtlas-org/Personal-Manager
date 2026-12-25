// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keep keyboard focus inside a container while it's active (a modal dialog): move focus in on open,
// wrap Tab/Shift+Tab at the edges, and hand focus back to whatever opened it on close. Extends the
// save/restore pattern in ui/Popover.tsx with the trap Popover deliberately omits. Escape stays the
// caller's job (Modal already handles it).
//
// The opener is captured during the render that first sees `active` — BEFORE React commits the
// dialog and applies any child `autoFocus`, which would otherwise move `document.activeElement`
// inside the dialog and make "restore" point at an element that's about to unmount.
//
// Pure DOM + refs, so it unit-tests in jsdom: jsdom doesn't move focus on a real Tab keypress, but
// it does honour programmatic `.focus()` and dispatched keydown events, which is all this relies on.
//
// NESTED DIALOGS: a trap stands down while a deeper modal dialog holds focus. `Modal` does not
// portal, so a dialog opened from inside another one is a DOM DESCENDANT of it and the same
// bubbling keydown reaches both traps. Without this rule the outer trap also runs and wraps Tab
// against the union of BOTH dialogs' focusables — so Tab off the last button of a confirmation
// lands somewhere in the window behind it. See lib/useDialogLayer.ts for the Escape half of the
// same problem.
//
// FOCUS ON NOTHING. A click on the dimmed page or on the title bar, or the control that had focus
// going away, leaves focus on the body, outside the container and its listener. The next Tab carries on
// from there: to a control of this dialog, which is left alone, or to one behind it, from which focus
// is brought back in. Only the topmost dialog does this.
//
// WHEN THE OPENER IS GONE. Restoring needs the opener still in the page, and it can go while the
// dialog is up: the row that opened it re-renders away, or it was the link notice's ×, which moves
// into the topmost dialog as a new element (LinkNotice). An opener that was the body (blurred before
// the dialog opened) counts as none, and so does one that can't take focus (the button that began a
// change of the vault is disabled until its answer is in). If focus fell with the dialog, it then goes
// to the dialog this one was opened over, if any, so it stays inside that dialog's trap instead of on
// the body outside it; focus something has been given since (the event editor's Save, from a timer) is
// left alone.
// And an opener marked `data-focus-return="<name>"` is handed on: the notice's new × mounts a
// commit after this cleanup (once useDialogLayer's change re-renders it), claims the name from its
// layout effect (`claimFocusReturn`), and takes focus if focus is still where this left it. React
// runs that commit before the next microtask, when an unclaimed hand-on lapses.
//
// A DIALOG THAT OPENS AS ANOTHER CLOSES (the command palette's Settings row opens Settings and closes
// the palette in one event): the render-time capture is then the palette's own input, a control of a
// dialog that is gone by the time this one closes. The effect swaps it for the opener that dialog
// recorded (`openerBehind`), so Escape from Settings returns to what had focus before Ctrl+K, or
// hands on to the notice's × by name just as a direct open does.

import { useEffect, useRef, type RefObject } from "react";
import { isTabKey } from "./tabKey";
import { findTopmostModal } from "./useDialogLayer";

/** An opener's mark: the name of the element that stands in for it once it's gone. */
const FOCUS_RETURN = "data-focus-return";

/** The one hand-on waiting to be claimed: the gone opener's name, and the element this trap's
 *  cleanup left focus on (null: the body, focus on nothing). */
let handedOn: { name: string; left: Element | null } | null = null;

/** For an element marked `data-focus-return={name}`, from its layout effect when it mounts: take
 *  focus if a trap just closed whose opener was the element of that name, now gone, and nothing has
 *  moved focus since. */
export function claimFocusReturn(name: string, el: HTMLElement): void {
  const waiting = handedOn;
  if (waiting === null || waiting.name !== name) return;
  handedOn = null;
  const at = document.activeElement;
  const untouched = waiting.left ? at === waiting.left : at === null || at === document.body;
  if (untouched && el.isConnected) el.focus();
}

/** A modal dialog or a modal alert dialog (PM's own question for a mod's call). */
const MODAL_DIALOG = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

/** The opener each open trap recorded, by its container, so a dialog that closes in the same commit as
 *  another opens can say where ITS focus came from (see `openerBehind`). */
const openersByContainer = new WeakMap<Element, HTMLElement | null>();

/** The opener a trap just recorded, made real. A dialog that opens as another closes in the same event
 *  (the command palette's Settings row: open Settings, close the palette) renders while the closing
 *  one's control still holds focus, so the render-time capture is a control inside a dialog that is
 *  gone by the time this runs. Keeping it would leave nothing to restore on close, and focus on the
 *  body. The control that had focus before THAT dialog was opened is what the person left, so it is
 *  used instead. A dialog still in the page is left alone: a dialog opened from inside another one
 *  records the control it was opened from, and that is right. */
function openerBehind(captured: HTMLElement | null): HTMLElement | null {
  if (!captured || captured.isConnected) return captured;
  const gone = captured.closest(MODAL_DIALOG);
  if (!gone || gone.isConnected || !openersByContainer.has(gone)) return captured;
  return openersByContainer.get(gone) ?? null;
}

/** A modal dialog nested inside `container` currently holds focus, so this trap is not the one in
 *  charge. Matches on the ARIA that makes a dialog modal rather than on a component, so a
 *  hand-rolled overlay that declares the same semantics is honoured too. */
function deeperDialogHasFocus(container: HTMLElement): boolean {
  const nested = container.querySelectorAll<HTMLElement>(MODAL_DIALOG);
  return Array.from(nested).some((el) => el.contains(document.activeElement));
}

// TAB-REACHABLE, not merely focusable. `tabindex="-1"` means "focusable by script, not by Tab", so
// an element carrying it is never a stop the trap should wrap against — and the generic arm below
// always said so while the five element arms did not. The command palette is where that inconsistency
// bites: its result rows are `<button tabIndex={-1}>` driven by `aria-activedescendant`, so the trap
// counted them as stops, decided the input was neither first nor last, and let the very first Tab
// walk straight out of the dialog. With them excluded the input is the only stop and Tab refocuses
// it, which is what a palette should do.
const FOCUSABLE = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function focusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE));
}

/** Focus is on no control at all, which the DOM calls the body. */
function onNothing(): boolean {
  const at = document.activeElement;
  return at === null || at === document.body;
}

export function useFocusTrap(active: boolean, containerRef: RefObject<HTMLElement | null>): void {
  // Capture the opener during render, before the dialog's child autoFocus can steal it (see header).
  const openerRef = useRef<HTMLElement | null>(null);
  const wasActive = useRef(false);
  if (active && !wasActive.current) {
    openerRef.current = document.activeElement as HTMLElement | null;
  }
  wasActive.current = active;

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    // The dialog this one was opened over (Modal doesn't portal, so it's an ancestor), where focus
    // goes back to if the opener is gone by the time this one closes (see header).
    const outer = container.parentElement?.closest<HTMLElement>(MODAL_DIALOG) ?? null;
    // The render-time capture may be a control of a dialog that closed in this same commit.
    openerRef.current = openerBehind(openerRef.current);
    openersByContainer.set(container, openerRef.current);

    // Initial focus — unless a child already grabbed it (React `autoFocus`): honour that.
    if (!container.contains(document.activeElement)) {
      const initial =
        container.querySelector<HTMLElement>("[data-autofocus]") ??
        focusable(container)[0] ??
        container;
      initial.focus();
    }

    const onKey = (e: KeyboardEvent) => {
      if (!isTabKey(e)) return;
      if (deeperDialogHasFocus(container)) return;
      const items = focusable(container);
      if (items.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        // The container itself counts as the top: it holds focus after a click on the dialog's
        // background (`tabIndex={-1}` takes a click) or when the link notice's × hands it back
        // (LinkNotice), and the engine's own Shift+Tab from there walks out of the dialog.
        if (activeEl === first || activeEl === container || !container.contains(activeEl)) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last || !container.contains(activeEl)) {
        e.preventDefault();
        first.focus();
      }
    };

    // Focus on nothing (see header): `onKey` never hears a key pressed there.
    let tabbedFromNothing: "first" | "last" | null = null;
    const onKeyAnywhere = (e: KeyboardEvent) => {
      tabbedFromNothing = null;
      if (!isTabKey(e) || e.defaultPrevented || !onNothing()) return;
      if (findTopmostModal() !== container) return;
      tabbedFromNothing = e.shiftKey ? "last" : "first";
      // The engine moves focus as soon as the key has been heard; anything later is another matter.
      setTimeout(() => (tabbedFromNothing = null), 0);
    };
    const onFocusIn = (e: FocusEvent) => {
      const edge = tabbedFromNothing;
      tabbedFromNothing = null;
      if (edge === null || container.contains(e.target as Node)) return;
      const items = focusable(container);
      (items[edge === "first" ? 0 : items.length - 1] ?? container).focus();
    };

    container.addEventListener("keydown", onKey);
    document.addEventListener("keydown", onKeyAnywhere);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      container.removeEventListener("keydown", onKey);
      document.removeEventListener("keydown", onKeyAnywhere);
      document.removeEventListener("focusin", onFocusIn);
      const opener = openerRef.current;
      if (opener && opener !== document.body && document.contains(opener)) {
        opener.focus();
        if (document.activeElement === opener) return;
      }
      // Gone, or disabled meanwhile (or never anything). Focus someone has put somewhere since (the
      // event editor's Save, from a timer) stays there; focus that fell with this dialog goes to the
      // dialog underneath.
      if (!onNothing()) return;
      let left: Element | null = null;
      const under = outer && document.contains(outer) ? outer : findTopmostModal();
      if (under) {
        under.focus();
        left = under;
      }
      const name = opener?.getAttribute(FOCUS_RETURN);
      if (name) {
        const waiting = { name, left };
        handedOn = waiting;
        queueMicrotask(() => {
          if (handedOn === waiting) handedOn = null;
        });
      }
    };
  }, [active, containerRef]);
}
