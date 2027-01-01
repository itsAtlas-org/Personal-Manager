// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sidebar's tab list, drawn from lib/nav: the entries, their order and which ones show all come
// from there, so this file only says how a tab LOOKS. Some tabs carry something extra: Chats has its
// "+ New" beside it, Documents its count of files to review, People its count of meetings
// waiting for a "who did you meet?" answer, Focus a dot when something its box looked up on the web
// came back while another tab was open, and Assistant one while another app's suggestion waits.
//
// Right-click a tab for Pin / Unpin, Move up / Move down, Hide, and every tab with a tick box, so one
// that is hidden can come back; the sidebar's empty parts give the ticks alone. One handler on the list,
// not one per tab: the tab under the pointer is found from `data-nav-id`, which also covers Chats'
// "+ New", a button of its own beside the tab. Holding a tab for a second picks it up to drag
// somewhere else (`useNavDrag`), through one handler on the list the same way.

import {
  useImperativeHandle,
  useRef,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { useLookedUpElsewhere } from "../lib/focusTalk";
import { useModRows } from "../lib/modRows";
import {
  isActiveEntry,
  learningToolsShown,
  navMenuItems,
  navMovesBlocked,
  readNavPlacement,
  useNav,
  writeNavPlacement,
  type NavPlacement,
  type View,
} from "../lib/nav";
import { useTheme } from "../theme";
import { AttentionDot } from "./AttentionDot";
import { cn, NavItem, VisuallyHidden } from "./ui";
import { NAV_HOLD_HINT_MS, NAV_HOLD_MS, useNavDrag } from "./useNavDrag";
import { say } from "../kit/lib/words";

/** How long the held tab's bar takes to fill: from the hint to the pick-up, so it is full exactly
 *  when the tab lifts. */
const HOLD_FILL = { "--pm-nav-hold": `${NAV_HOLD_MS - NAV_HOLD_HINT_MS}ms` } as CSSProperties;

interface Props {
  view: View;
  onNavigate: (view: View) => void;
  /** Files and entries that wait to be reviewed: the count on the Documents row. */
  reviewCount: number;
  /** Meetings waiting for a "who did you meet?" answer: the count on the People row. */
  peopleCount?: number;
  /** Start a new GLOBAL conversation (see Sidebar's `onNew`). */
  onNew: () => void;
  /** Set to what opens the list of tabs, for a right-click on the sidebar's empty parts. */
  menuRef?: RefObject<((e: ReactMouseEvent) => void) | null>;
}

/** The tab's own button in the list, by its id. */
function tabButton(nav: HTMLElement | null, id: string): HTMLElement | null {
  const row = [...(nav?.querySelectorAll<HTMLElement>("[data-nav-id]") ?? [])].find(
    (el) => el.dataset.navId === id,
  );
  return row?.querySelector<HTMLElement>("button") ?? null;
}

export function SidebarNav({ view, onNavigate, reviewCount, peopleCount, onNew, menuRef }: Props) {
  const { entries, placement, ctx, resolved } = useNav();
  const lookedUp = useLookedUpElsewhere(view === "focus");
  const { loaded: modsKnown, problem } = useModRows();
  const navRef = useRef<HTMLElement>(null);
  const { modelsVisible, setModelsVisible } = useTheme();
  // The open menu asks again right after a tick, before this is drawn anew.
  const models = useRef(modelsVisible);
  models.current = modelsVisible;
  // Moving waits for the mods to be read; when the read failed, say so rather than wait in silence.
  const blocked = navMovesBlocked(modsKnown, problem !== null);

  // A Move, from the menu or a drop, reorders the rows, and the moved tab's button can lose the
  // keyboard focus on the way: give it back once the list has redrawn.
  function apply(next: NavPlacement, moved?: string) {
    writeNavPlacement(next);
    if (moved) setTimeout(() => tabButton(navRef.current, moved)?.focus(), 0);
  }

  const drag = useNavDrag(navRef, {
    entries,
    placement,
    ctx,
    ready: modsKnown,
    notReady: blocked,
    onMove: apply,
  });
  const lifted = (id: string) => drag.dragging === id;
  const held = (id: string) => drag.pressing === id;

  function onMenu(e: ReactMouseEvent) {
    if (!wantsAppMenu(e)) return;
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-nav-id]") : null;
    const entry = resolved.shown.find((x) => x.id === row?.dataset.navId);
    openContextMenu(
      e,
      entry ? say("{label} tab", { label: entry.label }) : say("Sidebar tabs"),
      // The placement as it is stored: read again after a tick, which has just changed it.
      () => [
        ...navMenuItems(
          entry?.id ?? null,
          entries,
          readNavPlacement(ctx.depth),
          ctx,
          apply,
          blocked,
        ),
        // Not a tab, but the other thing in the sidebar that can be put away, and the way back to it.
        { kind: "separator" },
        {
          label: say("Models in use"),
          toggle: true,
          checked: models.current,
          onSelect: () => {
            models.current = !models.current;
            setModelsVisible(models.current);
          },
        },
      ],
      { withFallback: !entry },
    );
  }
  useImperativeHandle(menuRef, () => onMenu);

  return (
    <nav
      ref={navRef}
      // `relative`: the drop line and the pinned group's line are placed against the list's own box.
      // While a tab is carried, every row under the pointer shows the grabbing hand, not its own.
      className={cn(
        "relative flex flex-col gap-1 px-2 pb-2",
        drag.dragging !== null && "cursor-grabbing select-none [&_*]:cursor-grabbing",
      )}
      style={HOLD_FILL}
      onContextMenu={onMenu}
      onPointerDown={drag.onPointerDown}
    >
      {resolved.shown.map((entry) => {
        const item = (
          <NavItem
            active={isActiveEntry(entry, view)}
            onClick={() => onNavigate(entry.id)}
            helpId={entry.helpId}
            trailing={
              entry.id === "documents" && learningToolsShown(resolved) ? (
                <CountBadge count={reviewCount} />
              ) : entry.id === "people" ? (
                <CountBadge count={peopleCount} />
              ) : entry.id === "focus" && lookedUp ? (
                <AttentionDot label={say("Something PM looked up is waiting in Focus")} />
              ) : entry.source === "mod" ? (
                // A mod chose its own tab's name, so PM marks the row: a mod can't pass its tab
                // off as one of PM's by calling it "Settings".
                <span className="text-xs text-ink3">{say("mod")}</span>
              ) : undefined
            }
            // Held: from a moment in, a bar under the tab fills until the second is up, so the hold
            // is seen to register AND to run (index.css `pm-nav-hold`). It was a faint outline,
            // which looked like the pick-up below; a hand that moved on seeing it slipped off the
            // hold every time. Picked up: the accent's outline, on a dimmed row (the row stays
            // where it is until the drop), the only look with an outline.
            className={cn(
              entry.id === "chat" && "min-w-0 flex-1",
              lifted(entry.id) ? "ring-2 ring-inset ring-accent" : held(entry.id) && "pm-nav-hold",
            )}
          >
            {entry.label}
          </NavItem>
        );
        const rowClass = lifted(entry.id) ? "opacity-50" : undefined;
        if (entry.id !== "chat") {
          return (
            <div key={entry.id} data-nav-id={entry.id} className={rowClass}>
              {item}
            </div>
          );
        }
        // New sits on the Chats row because that is what it makes — not in the chrome above,
        // where it had no subject and cost the whole sidebar a line. A SIBLING of NavItem, never
        // its `trailing` slot: NavItem is itself a <button>, so a button inside it would be
        // invalid markup and every New click would also fire the navigate underneath.
        //
        // It makes a GLOBAL chat from every tab, including while a project is open. A button on
        // the Chats row reads as "new chat in Chats" no matter what is on screen behind it, so
        // scoping it to the open project silently — as its predecessor did — meant the same
        // control made two different things with nothing to tell them apart. A project's own
        // New sits over that project's conversation list below.
        return (
          <div
            key={entry.id}
            data-nav-id={entry.id}
            // A container, so a narrow sidebar shortens "+ New" to "+" before it cuts "Chats" short.
            className={cn("@container flex items-center gap-1", rowClass)}
          >
            {item}
            <button
              onClick={onNew}
              data-help="sidebar-new-chat"
              data-nav-nodrag=""
              title={say("New conversation")}
              aria-label={say("New conversation")}
              className="shrink-0 rounded-[var(--radius-sm)] px-1.5 py-1.5 text-xs text-ink3 transition hover:bg-surface hover:text-ink"
            >
              +<span className="hidden @[7.5rem]:inline"> {say("New")}</span>
            </button>
          </div>
        );
      })}
      {/* Drawn over the list while a tab is picked up, never as rows of it: nothing moves under the
          pointer until the drop. The dashed line parts the pinned tabs from the rest. */}
      {drag.boundary !== null && (
        <div
          aria-hidden
          data-nav-pin-line=""
          className="pointer-events-none absolute inset-x-2 border-t border-dashed border-ink4"
          style={{ top: `${drag.boundary}px` }}
        />
      )}
      {drag.line !== null && (
        <div
          aria-hidden
          data-nav-drop-line=""
          className="pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-accent"
          style={{ top: `${drag.line}px` }}
        />
      )}
      <VisuallyHidden role="status" aria-live="polite">
        {drag.said}
      </VisuallyHidden>
    </nav>
  );
}

/** The pill count shown on a nav row (e.g. pending reviews); renders nothing at zero. */
function CountBadge({ count }: { count?: number }) {
  if (count == null || count <= 0) return null;
  return (
    <span className="pm-count ml-2 rounded-[var(--radius-sm)] bg-accent-soft px-2 py-0.5 font-num text-xs font-medium text-accent-text">
      {count}
    </span>
  );
}
