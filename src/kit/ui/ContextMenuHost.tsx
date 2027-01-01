// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Draws PM's right-click menu (kit/lib/contextMenu) and answers every right-click no surface claimed.
// Mounted once per window, in main.tsx, and once per mod frame (a frame is a page of its own, with its
// own document and its own copy of the store, so the host a frame mounts draws only what that frame
// opened). The kit holds no way to open a link: the host is given `openUrl` (core's is
// `lib/linkFailure`'s `openLink`, a frame's the bridge's `shell.openLink`) and, with none, a link's menu
// offers Copy link alone.
//
// The fallback listens on the document in the bubble phase, so it runs after React has delivered the
// event to every surface: a surface that opened its own menu has called preventDefault by then, and
// is left alone. Core's Open link says in the link notice when the link didn't open (lib/linkFailure).
//
// The keyboard: the Menu key and Shift+F10 are caught on the document before anything else sees them
// and turned into a `contextmenu` at the element with focus (see `openMenuFromKeyboard`). Not in text
// you type into, which keeps the system menu on those keys as it does for the mouse.

import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  closeContextMenu,
  currentContextMenu,
  inEditable,
  isMenuKey,
  openContextMenu,
  openMenuFromKeyboard,
  placeMenu,
  refreshContextMenu,
  searchMenu,
  setFallbackActions,
  useContextMenu,
  type MenuItem,
} from "../lib/contextMenu";
import { useTopmostModalDialog } from "../lib/useDialogLayer";
import { say } from "../lib/words";

/** A shortcut as the menu shows it ("Ctrl+Z", "⌘⇧Z") in the form `aria-keyshortcuts` reads
 *  ("Control+Z", "Meta+Shift+Z"). */
const keyShortcut = (hint: string) =>
  hint
    .replace("Ctrl+", "Control+")
    .replace("⌘", "Meta+")
    .replace("⇧", "Shift+")
    .replace("⌥", "Alt+")
    .replace("←", "ArrowLeft")
    .replace("→", "ArrowRight")
    .replace("↑", "ArrowUp")
    .replace("↓", "ArrowDown");

/** How long a native `contextmenu` that follows our own keydown is thrown away. Some engines send
 *  one at key-up (Windows) as well as at key-down, and the second would open the system menu. */
const NATIVE_FOLLOW_UP_MS = 500;

/** Rows are the menu's own buttons: items and the colour swatches. A disabled row takes focus with
 *  the arrow keys like any other, so a screen reader hears that it is there, and why where it says:
 *  it is `aria-disabled` and does nothing when pressed (the APG's menu pattern), never the native
 *  `disabled`, which can't be focused (#1136). */
const ROWS = "[role^=menuitem]";
/** The rows that do something: where a menu opened by key starts, and where a letter jumps. */
const USABLE_ROWS = `${ROWS}:not([aria-disabled])`;

export function ContextMenuHost({ openUrl }: { openUrl?: (url: string) => void }) {
  const menu = useContextMenu();
  const dialog = useTopmostModalDialog();
  // What a screen reader hears after a copy: the menu has closed and shows nothing.
  // `n` makes the same words twice in a row a change: a reader says nothing for text that didn't change.
  const [said, setSaid] = useState({ text: "", n: 0 });
  const saidTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    // The one place that knows how to open a link and how to copy, for the fallback below and for
    // any surface that asks for `withFallback`.
    const actions = {
      openUrl,
      copy: (text: string, spoken = say("Copied")) => {
        // Said only once it has worked: with no clipboard to write to, nothing was copied.
        navigator.clipboard?.writeText(text).then(
          () => {
            setSaid((s) => ({ text: spoken, n: s.n + 1 }));
            clearTimeout(saidTimer.current);
            saidTimer.current = setTimeout(() => setSaid((s) => ({ text: "", n: s.n })), 2000);
          },
          () => {},
        );
      },
    };
    setFallbackActions(actions);
    // Windows sends its own contextmenu when the key comes UP, so a key held a while must still be
    // covered: `keyHeld` from our key-down to the key-up, then the grace period after it. A mouse
    // press in between means the next one is a real right-click, which is let through.
    let swallowUntil = 0;
    let keyHeld = false;
    const onMenu = (e: MouseEvent) => {
      if (e.defaultPrevented || e.shiftKey || inEditable(e.target)) return;
      // With nothing to offer, still no system menu: its Back and Reload would reset PM.
      openContextMenu(e, say("Menu"), [], { withFallback: true });
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isMenuKey(e) || e.repeat) return;
      const open = currentContextMenu();
      if (open) {
        // The key that asked for the menu puts it away again. Windows still sends its own contextmenu
        // when this key comes up, which would open a menu again: swallow that one too.
        e.preventDefault();
        closeContextMenu();
        open.returnFocus?.focus();
        keyHeld = true;
        swallowUntil = performance.now() + NATIVE_FOLLOW_UP_MS;
        return;
      }
      const at = document.activeElement;
      if (inEditable(at)) return;
      if (openMenuFromKeyboard(at)) {
        e.preventDefault();
        e.stopPropagation();
        keyHeld = true;
        swallowUntil = performance.now() + NATIVE_FOLLOW_UP_MS;
      }
    };
    const onKeyUp = (e: globalThis.KeyboardEvent) => {
      if (!keyHeld || (e.key !== "ContextMenu" && e.key !== "F10")) return;
      keyHeld = false;
      swallowUntil = performance.now() + NATIVE_FOLLOW_UP_MS;
    };
    const onMouseDown = () => {
      keyHeld = false;
      swallowUntil = 0;
    };
    // Only a real one: our own is not trusted, and must get through.
    const onNative = (e: MouseEvent) => {
      if (e.isTrusted && (keyHeld || performance.now() < swallowUntil)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    document.addEventListener("contextmenu", onMenu);
    document.addEventListener("contextmenu", onNative, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("mousedown", onMouseDown, true);
    return () => {
      document.removeEventListener("contextmenu", onMenu);
      document.removeEventListener("contextmenu", onNative, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("mousedown", onMouseDown, true);
      setFallbackActions(null);
      clearTimeout(saidTimer.current);
    };
  }, [openUrl]);

  return (
    <>
      {/* Always there, so a change to it is announced: the menu is gone by the time a copy lands. A
          live region and not role="status", which the page's own notices already use and tests
          and readers look for by that name. */}
      <div aria-live="polite" aria-atomic="true" style={SR_ONLY}>
        <span key={said.n}>{said.text}</span>
      </div>
      {/* Keyed on the open, so each opening starts fresh (focus, placement) even at the same spot. */}
      {menu &&
        createPortal(
          <Menu key={`${menu.x},${menu.y},${menu.label}`} />,
          // Inside an open dialog, or `aria-modal` hides it from a screen reader. Still `fixed`: the
          // dialog has no transform (Modal's header).
          dialog ?? document.body,
        )}
    </>
  );
}

/** Off-screen but read aloud. Inline, because a mod's frame has its own stylesheet and the kit
 *  can't count on a utility class being in it. */
const SR_ONLY = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

function Menu() {
  const menu = useContextMenu()!;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const items = searchMenu(menu.items, typed);

  // Measured before paint, so it never shows in the wrong place first.
  useLayoutEffect(() => {
    // Its laid-out size, not its rect: a look's entrance starts the menu smaller than it ends up.
    const { offsetWidth: w, offsetHeight: h } = ref.current!;
    setPos(placeMenu(menu.x, menu.y, w, h, window.innerWidth, window.innerHeight));
  }, [menu.x, menu.y]);

  // Focus only once it is placed and showing: until then it is `visibility: hidden`, and a browser
  // will not focus a hidden element, so the arrow keys and Escape did nothing. Opened by key, the
  // first item you can use; with the mouse, the menu itself, so the arrow keys work at
  // once and no row starts lit up that the pointer never touched. A menu with a search starts in it.
  const placed = pos !== null;
  useLayoutEffect(() => {
    if (!placed) return;
    const el = ref.current!;
    const first = menu.viaKeyboard ? el.querySelector<HTMLElement>(USABLE_ROWS) : null;
    (field.current ?? first ?? el).focus();
  }, [placed, menu.viaKeyboard]);

  // Anything else ends it: a press outside, the window losing focus or resizing, a scroll.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeContextMenu();
    };
    const close = () => closeContextMenu();
    const onScroll = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) closeContextMenu();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  const choose = (onSelect: () => void) => {
    const back = menu.returnFocus;
    closeContextMenu();
    // Back to where the user was BEFORE the action runs: a dialog the action opens remembers the
    // focused element as its opener, and the focused row is about to be removed with the menu.
    if (back?.isConnected) back.focus();
    onSelect();
    // And once more after it, for an action that left focus on nothing (the row it was on went away,
    // a field it focused was removed). Not when focus went somewhere on purpose, a dialog's own
    // field included: that stays where the action put it.
    queueMicrotask(() => {
      const at = document.activeElement;
      const lost = !at || at === document.body || ref.current?.contains(at);
      if (lost && back?.isConnected) back.focus();
    });
  };

  // A tick box leaves the menu where it is, with the focus on it.
  const tick = (onSelect: () => void) => {
    if (!menu.read) return choose(onSelect);
    onSelect();
    refreshContextMenu();
  };

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeContextMenu();
      menu.returnFocus?.focus();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      closeContextMenu();
      menu.returnFocus?.focus();
      return;
    }
    const inField = e.target === field.current;
    if (inField) {
      // Its own keys are for the text. Down, or Enter, goes to what was found.
      if (e.nativeEvent.isComposing || (e.key !== "ArrowDown" && e.key !== "Enter")) return;
      e.preventDefault();
      ref.current!.querySelector<HTMLElement>(ROWS)?.focus();
      return;
    }
    const step =
      e.key === "ArrowDown" || e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowUp" || e.key === "ArrowLeft"
          ? -1
          : 0;
    const items = [...ref.current!.querySelectorAll<HTMLElement>(ROWS)];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (field.current && ((e.key === "ArrowUp" && at === 0) || isTyping(e))) {
      // Back up to the search. A letter typed on a row lands in it.
      if (e.key === "ArrowUp") e.preventDefault();
      field.current.focus();
      return;
    }
    if (step) {
      e.preventDefault();
      // From the menu itself (nothing chosen yet), Down starts at the top and Up at the bottom.
      const next = at < 0 ? (step > 0 ? 0 : items.length - 1) : at + step;
      items[(next + items.length) % items.length].focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1].focus();
    } else if (isTyping(e)) {
      // Typing a letter jumps to the next row that starts with it.
      const from = at + 1;
      const hit = [...items.slice(from), ...items.slice(0, from)].find(
        (el) =>
          el.matches(USABLE_ROWS) && rowName(el).toLowerCase().startsWith(e.key.toLowerCase()),
      );
      if (hit) {
        e.preventDefault();
        hit.focus();
      }
    }
  }

  const rows = items.map((item, i) => (
    <Row
      key={i}
      item={item}
      choose={item.kind !== "separator" && "toggle" in item && item.toggle ? tick : choose}
    />
  ));
  const searches = menu.search !== undefined;
  return (
    <div
      ref={ref}
      // With a search in it the panel only holds the menu: a menu has no fields.
      role={searches ? "group" : "menu"}
      tabIndex={-1}
      aria-label={menu.label}
      // A press inside is a press inside whatever opened it: the pinboard note keeps its edit going
      // through a press in any popover panel (NoteBody's outside-press rule).
      data-popover-panel=""
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      // Keep the selection and the caret where they were, so Copy and the table changes act on them.
      onMouseDown={(e) => {
        if (e.target !== field.current) e.preventDefault();
      }}
      className={`pm-menu fixed z-[70] max-h-[calc(100vh-8px)] outline-none rounded-[var(--radius-sm)] border border-border2 bg-panel p-1 text-[0.8125rem] shadow-lg ${
        // One width while it is searched, whatever is left of the rows.
        searches
          ? "flex w-[min(24rem,calc(100vw-8px))] flex-col"
          : "min-w-[11rem] max-w-[18rem] overflow-y-auto"
      }`}
      style={pos ?? { left: menu.x, top: menu.y, visibility: "hidden" }}
    >
      {searches ? (
        <>
          <input
            ref={field}
            type="search"
            aria-label={menu.search}
            placeholder={menu.search}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="mb-1 w-full shrink-0 rounded-[var(--radius-sm)] border border-border2 bg-surface px-2 py-1.5 text-ink outline-none placeholder:text-ink3 focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          />
          <div role="menu" aria-label={menu.label} className="min-h-0 overflow-y-auto">
            {rows}
          </div>
          <p aria-live="polite" className="m-0 px-2 text-ink3">
            {items.length === 0 ? say("Nothing with that name.") : ""}
          </p>
        </>
      ) : (
        rows
      )}
    </div>
  );
}

/** A key that writes something, and isn't the Space that presses a row. */
const isTyping = (e: KeyboardEvent) =>
  e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;

/** What a row is called, for jumping to it by its first letter. */
const rowName = (el: HTMLElement) => el.dataset.label ?? el.getAttribute("aria-label") ?? "";

function Row({ item, choose }: { item: MenuItem; choose: (f: () => void) => void }) {
  const goes = useId();
  if (item.kind === "separator")
    return <div role="separator" className="my-1 border-t border-[var(--rule)]" />;
  if (item.kind === "swatches")
    return (
      // `gap-2` between 16px dots puts their centres 24px apart, so the 24px target each one is owed
      // (WCAG 2.5.8) never overlaps its neighbour's.
      <div role="group" aria-label={item.label} className="flex items-center gap-2 px-2 py-1.5">
        <span className="mr-auto text-ink3">{item.label}</span>
        {item.options.map((o) => (
          <button
            key={o.color}
            type="button"
            role="menuitemradio"
            aria-checked={o.active}
            aria-label={o.name}
            title={o.name}
            onClick={() => choose(o.onSelect)}
            className={`h-4 w-4 rounded-full border focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              o.active ? "ring-1 ring-ink3 ring-offset-1 ring-offset-[var(--panel)]" : ""
            }`}
            style={{
              background: o.color.startsWith("#") ? o.color : `var(--${o.color})`,
              borderColor: "color-mix(in oklab, var(--ink) 20%, transparent)",
            }}
          />
        ))}
      </div>
    );
  return (
    <button
      type="button"
      // One choice among several (a status) is a radio, a tick box a checkbox, anything else an action.
      role={
        item.checked === undefined ? "menuitem" : item.toggle ? "menuitemcheckbox" : "menuitemradio"
      }
      aria-checked={item.checked}
      // See ROWS for why this is not the native attribute.
      aria-disabled={item.disabled || undefined}
      data-label={item.label}
      // Where it goes is heard after the name, which stays "Open link".
      aria-label={item.goes && item.label}
      aria-describedby={item.goes && goes}
      aria-keyshortcuts={item.hint ? keyShortcut(item.hint) : undefined}
      // Enter and Space arrive here too. A refused row is not a choice, so the menu stays.
      onClick={() => {
        if (!item.disabled) choose(item.onSelect);
      }}
      // `min-h-6`: a row is never under 24px tall (WCAG 2.5.8), whatever the text size.
      // A disabled row's words fade, not the row: its focus highlight stays at full strength.
      className={`pm-menu-row flex min-h-6 w-full items-center gap-4 rounded-[var(--radius-sm)] px-2 py-1 text-left hover:bg-surface focus:bg-surface focus:outline-none aria-disabled:[&>*]:opacity-50 aria-disabled:[&:not(:focus)]:bg-transparent ${
        item.danger ? "text-st-due" : "text-ink2"
      }`}
    >
      {item.checked !== undefined && (
        <span
          aria-hidden
          className={`-mr-2 shrink-0 text-accent-text ${
            item.toggle
              ? "flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border border-ink4 text-[0.6875rem] leading-none"
              : "w-3"
          }`}
        >
          {item.checked ? "✓" : ""}
        </span>
      )}
      <span className="min-w-0 flex-1 break-words">
        {item.label}
        {item.goes && (
          // Broken anywhere and never cut off here: what was too long is already shortened where that
          // hides nothing (kit/lib/linkAddress).
          <span id={goes} dir="ltr" className="block break-all text-[0.75rem] text-ink3">
            {item.goes.warning && (
              <strong className="block break-normal text-st-due">{item.goes.warning} </strong>
            )}
            <strong className="font-semibold break-normal wrap-anywhere text-ink">
              {/* A new line starts after a dot, so that the owner's name stays in one piece. */}
              {item.goes.host.match(/[^.]+\.*|\.+/g)?.map((part, i) => (
                <Fragment key={i}>
                  {part}
                  <wbr />
                </Fragment>
              ))}
            </strong>
            {item.goes.rest}
          </span>
        )}
      </span>
      {/* The shortcut is for the eye; its key is named in `aria-keyshortcuts` instead, so the item's
          name stays "Undo" rather than "UndoCtrl+Z". */}
      {item.hint && (
        <span aria-hidden className="shrink-0 font-mono text-[0.6875rem] text-ink4">
          {item.hint}
        </span>
      )}
    </button>
  );
}
