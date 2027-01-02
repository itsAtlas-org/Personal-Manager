// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Voice input in text boxes (#1268): the microphone on the box the cursor is in, the shortcut, and what
// shows while PM listens. Mounted once per page, and there only while the Voice mod runs: in each of PM's
// windows (components/DictationHost.tsx), and in the page of a mod that may have words (ModDictation.tsx).
//
// While PM listens, that is always on screen: "Listening" with the loudness beside the box, and the
// microphone itself lit. What ends it is in controller.ts and keys.ts.
//
// Like the link notice it goes into the topmost dialog while one is open. It never takes the focus: the
// box keeps its cursor through a press on the button. The press isn't passed on to the page either, or a
// popover around the box would take it for a press outside and close. It isn't marked as a popover itself:
// it is there all the time, and the Calendar takes no press while one is open.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { isLetterKey } from "../lib/letterKey";
import { MOD, SHIFT } from "../lib/setupGuide";
import { useTopmostModalDialog } from "../lib/useDialogLayer";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { GripIcon } from "../ui/GripIcon";
import { IconButton } from "../ui/IconButton";
import { MicrophoneIcon } from "../ui/MicrophoneIcon";
import { TONE_MIX, TONE_TOKEN } from "../ui/tone";
import { VisuallyHidden } from "../ui/VisuallyHidden";
import type { Dictating, Dictation } from "./controller";
import { fieldOf, type Field } from "./field";
import { HOLD_MS, isDictationKey, isReleaseOf, isUndoKey, meansWhileListening } from "./keys";
import { useMoving, type Place } from "./moving";
import { Loudness } from "./Loudness";
import { isPage, keepClear, spotFor, type Spot } from "./place";
import { say } from "../lib/words";

const KEYS = `${MOD}${SHIFT}D`;
/** Brings back what was said, too, while the clean text is the last thing that went into the box. The host does
 *  that itself: a box's own undo may take the words along, or be a whole board's. */
const UNDO = `${MOD}Z`;

const WORDS: Record<Dictating["phase"], string> = {
  opening: say("Opening the microphone…"),
  listening: say("Listening"),
  ending: say("Writing the last words…"),
  tidying: say("Tidying up…"),
};

/** What the sign says. Speech that leaves this computer is said for as long as it does. */
function saying({ phase, company, live }: Dictating): string {
  if (!company || phase === "opening") return WORDS[phase];
  if (phase === "tidying") return say("Tidying up, through {company}…", { company });
  if (phase === "ending")
    return live ? WORDS.ending : say("{company} is writing it down…", { company });
  return live
    ? say("Listening, through {company}", { company })
    : say("Listening, through {company}. The words come when you stop.", { company });
}

/** The box the cursor is in, when words can go into it. */
function useFocusedField(): Field | null {
  const [field, setField] = useState<Field | null>(() => fieldOf(document.activeElement));
  useEffect(() => {
    const look = () => setField(fieldOf(document.activeElement));
    // While the focus is on its way it is nowhere.
    const later = () => queueMicrotask(look);
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", later);
    };
  }, []);
  return field;
}

export interface DictationHostProps {
  dictation: Dictation;
  /** The way to Settings › Voice, where there is one. */
  settings?: () => (() => void) | null;
}

export function DictationHost({ dictation, settings }: DictationHostProps) {
  const { now, trouble, words, unsent, tidied, others } = useSyncExternalStore(
    dictation.subscribe,
    dictation.state,
  );
  const focused = useFocusedField();
  const field = now?.field ?? focused;
  const dialog = useTopmostModalDialog();
  const host = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const { place: put, handle } = useMoving(field);

  useKeysAndPresses(host, dictation);
  // The switch went off, PM locked, or the window is closing.
  useEffect(() => () => dictation.drop(), [dictation]);
  // Why it ended is said beside its box, and goes with it.
  useEffect(() => dictation.dismiss, [dictation, focused]);

  // An editor changes its text without a word when it undoes something, so a key counts too.
  useEffect(() => {
    if (!tidied) return;
    const names = ["input", "keyup"] as const;
    names.forEach((name) => document.addEventListener(name, dictation.look, true));
    return () => names.forEach((name) => document.removeEventListener(name, dictation.look, true));
  }, [dictation, tidied]);

  const place = useCallback(() => {
    if (!field?.isConnected) {
      // WebKit doesn't say that the box the cursor was in is gone.
      if (field) dictation.keep();
      return setSpot(null);
    }
    const size = host.current?.querySelector("button")?.offsetWidth || 24;
    // It can be read only for a moment, while what was in it is being sent.
    const next = fieldOf(field) ? spotFor(field, size, host.current) : null;
    setSpot((was) =>
      was && next && was.left === next.left && was.top === next.top && was.room === next.room
        ? was
        : next,
    );
  }, [field, dictation]);

  useLayoutEffect(() => {
    place();
    if (!field) return;
    const sized = new ResizeObserver(place);
    sized.observe(field);
    // What opens with a movement ends it somewhere else.
    const moved = ["scroll", "transitionend", "animationend", "input"] as const;
    moved.forEach((name) => document.addEventListener(name, place, true));
    window.addEventListener("resize", place);
    const attributes = new MutationObserver(place);
    attributes.observe(field, { attributeFilter: ["readonly", "disabled", "contenteditable"] });
    return () => {
      sized.disconnect();
      attributes.disconnect();
      moved.forEach((name) => document.removeEventListener(name, place, true));
      window.removeEventListener("resize", place);
    };
  }, [field, place, dialog]);

  const room = spot?.room ?? 0;
  useLayoutEffect(() => (field ? keepClear(field, room) : undefined), [field, room]);

  // Natively, so that what listens on the page hears nothing of it (see the header).
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const keep = (e: Event) => {
      if (e.type === "mousedown") e.preventDefault();
      e.stopPropagation();
    };
    const names = ["mousedown", "pointerdown", "touchstart"];
    names.forEach((name) => el.addEventListener(name, keep));
    return () => names.forEach((name) => el.removeEventListener(name, keep));
  }, [dialog]);

  /** The microphone is open, or the words it heard are still coming. */
  const busy = now !== null && now.phase !== "tidying";
  const press = () => {
    if (busy) dictation.stop();
    else if (field) dictation.start(field);
  };

  const sign = now && (
    <Sign handle={handle} className="gap-2">
      {busy && <Loudness level={now.phase === "listening" ? now.level : 0} />}
      <span className="min-w-0">{now.hint ?? saying(now)}</span>
      {now.saying && (
        // The newest of it, as much as there is room for. A screen reader reads what gets into the box.
        <span
          aria-hidden="true"
          title={say("PM checks whose voice this is before it writes it down.")}
          className="flex max-w-56 justify-end overflow-hidden whitespace-nowrap text-ink3"
        >
          <span>{now.saying}</span>
        </span>
      )}
      {now.phase !== "ending" && (
        <Button
          variant="tertiary"
          size="xs"
          tabIndex={-1}
          onClick={() => (busy ? dictation.stop() : dictation.leave())}
          className="-mr-2"
        >
          {busy ? say("Stop") : say("Leave as spoken")}
        </Button>
      )}
    </Sign>
  );
  const why = trouble && (
    <Trouble text={trouble} dictation={dictation} settings={settings?.() ?? null} />
  );
  // Its box may be gone, or was in the page of a mod that is.
  const beside = field?.isConnected ? field : null;

  const view = (
    <div ref={host} data-dictation-host="" className="contents">
      <VisuallyHidden role="status">
        {now
          ? `${saying(now)} ${now.hint ?? ""}`
          : tidied
            ? say("Tidied up. {undo} brings back what you said.", { undo: UNDO })
            : ""}
      </VisuallyHidden>
      {field && spot && (
        <IconButton
          label={busy ? say("Stop listening") : say("Speak")}
          title={
            busy
              ? say("Stop ({keys})", { keys: KEYS })
              : say("Speak instead of typing ({keys}, or hold it)", { keys: KEYS })
          }
          aria-pressed={busy}
          variant={busy ? "pressed" : "ghost"}
          // The box has the keyboard, and the shortcut does the same.
          tabIndex={-1}
          onClick={press}
          className={`fixed z-[60] ${isPage(field) ? "bg-panel" : ""}`}
          style={{ left: spot.left, top: spot.top }}
        >
          <MicrophoneIcon />
        </IconButton>
      )}
      {beside && sign && (
        <Beside field={beside} put={put}>
          {sign}
        </Beside>
      )}
      {beside && tidied && !trouble && (
        <Beside field={beside} put={put}>
          <TidiedUp dictation={dictation} handle={handle} />
        </Beside>
      )}
      {beside && why && <Beside field={beside}>{why}</Beside>}
      {(words || unsent || others || (!beside && (sign || why))) && (
        <div className="pointer-events-none fixed inset-x-2 bottom-4 z-[60] flex flex-col items-center gap-2">
          {!beside && sign}
          {!beside && why}
          {unsent && <Unsent why={unsent.why} dictation={dictation} />}
          {others && <SomebodyElse {...others} host={host} dictation={dictation} />}
          {words && <Unplaced text={words} dictation={dictation} />}
        </div>
      )}
    </div>
  );
  return createPortal(view, dialog ?? document.body);
}

/** What PM is doing with the user's words. All of it but its buttons drags it, and the dots say so. */
function Sign({
  handle,
  className,
  children,
}: {
  handle: React.RefCallback<HTMLElement>;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <span
      ref={handle}
      className={`pm-paper group pointer-events-auto relative flex cursor-grab touch-none select-none items-center rounded-[var(--radius-sm)] border border-border2 bg-panel px-3.5 py-1 text-xs text-ink2 shadow-lg active:cursor-grabbing ${className}`}
    >
      <span
        aria-hidden="true"
        title={say("Drag to move this")}
        className="absolute inset-y-0 left-0 grid w-3.5 place-items-center text-ink3 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <GripIcon />
      </span>
      {children}
    </span>
  );
}

/** Above the box's right end, or below it at the top of the window; or where the user has `put` it. */
function Beside({
  field,
  put,
  children,
}: {
  field: Field;
  put?: Place | null;
  children: React.ReactNode;
}) {
  const { top, bottom, left, right } = field.getBoundingClientRect();
  const above = top > 72;
  // On screen for as long as PM listens, also when the box has been scrolled away.
  const inWindow = (at: number, room: number) =>
    Math.max(8, Math.min(at, window.innerHeight - room));
  // From its other end when it is near the window's left side, where the sign would have no room.
  const near = right < 320;
  return (
    <div
      className={`pointer-events-none fixed z-[60] flex max-w-[min(26rem,calc(100vw-1rem))] ${near ? "" : "justify-end"}`}
      style={
        put
          ? { [put.side]: put.x, top: put.top }
          : {
              ...(near
                ? { left: Math.max(8, left) }
                : { right: Math.max(8, window.innerWidth - right) }),
              ...(above
                ? { bottom: inWindow(window.innerHeight - top + 6, 40) }
                : { top: inWindow(bottom + 34, 48) }),
            }
      }
    >
      {children}
    </div>
  );
}

/** The clean text has taken the place of what was said. */
function TidiedUp({
  dictation,
  handle,
}: {
  dictation: Dictation;
  handle: React.RefCallback<HTMLElement>;
}) {
  return (
    <Sign handle={handle} className="gap-1">
      <span>{say("Tidied up")}</span>
      <Button
        variant="tertiary"
        size="xs"
        tabIndex={-1}
        title={say("Back to what I said ({undo})", { undo: UNDO })}
        onClick={() => dictation.untidy()}
      >
        {say("Back to what I said")}
      </Button>
      <Button
        variant="tertiary"
        size="xs"
        tabIndex={-1}
        onClick={() => dictation.keep()}
        className="-mr-2"
      >
        {say("Keep")}
      </Button>
    </Sign>
  );
}

/** What was said and couldn't be sent. It stays while the user looks at their connection or their key. */
function Unsent({ why, dictation }: { why: string; dictation: Dictation }) {
  return (
    <div
      role="alert"
      className="pm-paper pointer-events-auto flex max-w-[34rem] flex-col gap-2 rounded-[var(--radius-sm)] border border-border2 bg-panel p-3 text-sm text-ink shadow-lg"
    >
      <span className="[overflow-wrap:anywhere]">{why}</span>
      <span className="text-xs text-ink3">
        {say("PM still has what you said, until you close this.")}
      </span>
      <span className="flex justify-end gap-2">
        <Button size="xs" variant="secondary" onClick={() => dictation.again()}>
          {say("Try again")}
        </Button>
        <Button size="xs" variant="tertiary" onClick={() => dictation.giveUp()}>
          {say("Dismiss")}
        </Button>
      </span>
    </div>
  );
}

/** What isn't in the box, because PM took it for another voice. PM is wrong now and then, so the user has the
 *  last word. */
function SomebodyElse({
  texts,
  field,
  unsure,
  host,
  dictation,
}: {
  texts: string[];
  field: Field;
  unsure: boolean;
  host: React.RefObject<HTMLElement | null>;
  dictation: Dictation;
}) {
  /** The words go to where the cursor was, and the keyboard with them when it was on a button here. */
  const answer = (what: () => void) => {
    if (host.current?.contains(document.activeElement) && field.isConnected) field.focus();
    what();
  };
  return (
    <div
      role="status"
      className="pm-paper pointer-events-auto flex max-w-[34rem] flex-col gap-2 rounded-[var(--radius-sm)] border border-border2 bg-panel p-3 text-sm text-ink shadow-lg"
    >
      <span className="text-xs text-ink3">
        {unsure
          ? say("Left out, because PM couldn’t check whose voice it is")
          : say("Left out, because it didn’t sound like you")}
      </span>
      <span className="max-h-40 select-text overflow-y-auto [overflow-wrap:anywhere]">
        {texts.map((text, i) => (
          <span key={i} className="block">
            {text}
          </span>
        ))}
      </span>
      <span className="flex justify-end gap-2">
        <Button size="xs" variant="secondary" onClick={() => answer(dictation.thatWasMe)}>
          {say("That was me")}
        </Button>
        <Button size="xs" variant="tertiary" onClick={() => answer(dictation.leaveOut)}>
          {say("Dismiss")}
        </Button>
      </span>
    </div>
  );
}

/** What was said for a box the user has left since, or that has something else in it by now. */
function Unplaced({ text, dictation }: { text: string; dictation: Dictation }) {
  return (
    <div
      role="status"
      className="pm-paper pointer-events-auto flex max-w-[34rem] flex-col gap-2 rounded-[var(--radius-sm)] border border-border2 bg-panel p-3 text-sm text-ink shadow-lg"
    >
      <span className="text-xs text-ink3">{say("What you said")}</span>
      <span className="max-h-40 select-text overflow-y-auto [overflow-wrap:anywhere]">{text}</span>
      <span className="flex justify-end gap-2">
        <Button
          size="xs"
          variant="secondary"
          // Where the system refuses, it stays, and can be selected.
          onClick={() =>
            void navigator.clipboard?.writeText(text).then(dictation.putAway, () => {})
          }
        >
          {say("Copy")}
        </Button>
        <Button size="xs" variant="tertiary" onClick={() => dictation.putAway()}>
          {say("Dismiss")}
        </Button>
      </span>
    </div>
  );
}

function Trouble({
  text,
  dictation,
  settings,
}: {
  text: string;
  dictation: Dictation;
  settings: (() => void) | null;
}) {
  return (
    <Callout
      tone="warning"
      size="md"
      body="ink"
      className="pointer-events-auto flex flex-col gap-2 text-ink2 shadow-lg"
      style={{
        background: `color-mix(in oklab, var(${TONE_TOKEN.warning}) ${TONE_MIX.surface}%, var(--bg))`,
      }}
    >
      <span className="[overflow-wrap:anywhere]">{text}</span>
      <span className="flex justify-end gap-2">
        {settings && (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              dictation.dismiss();
              settings();
            }}
          >
            {say("Voice settings")}
          </Button>
        )}
        <Button size="xs" variant="tertiary" onClick={() => dictation.dismiss()}>
          {say("Dismiss")}
        </Button>
      </span>
    </Callout>
  );
}

/** The shortcut, and everything that ends it but the button. Heard before the page hears it, so Enter
 *  and Escape do nothing else while PM listens. */
function useKeysAndPresses(host: React.RefObject<HTMLElement | null>, dictation: Dictation) {
  useEffect(() => {
    /** When the shortcut that began this went down, until it is let go. */
    let held: number | null = null;
    /** The shortcut's letter is still down, and would type itself again and again once Ctrl is up. Only
     *  `maybe` on a Mac, which doesn't say that a letter was let go while Cmd was down. */
    let letter: "down" | "maybe" | null = null;

    const onKeyDown = (e: KeyboardEvent) => {
      const swallow = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      // WebKit on Linux doesn't always say that a press is the same one going on.
      const again = e.repeat || (letter === "down" && !e.metaKey);
      if (letter && again && isLetterKey(e, "d")) return swallow();
      if (isDictationKey(e)) {
        const field = fieldOf(document.activeElement);
        if (!dictation.isOn() && !field) return;
        swallow();
        letter = "down";
        if (dictation.isOn() && !dictation.isTidying()) {
          held = null;
          dictation.stop();
        } else if (field) {
          held = Date.now();
          dictation.start(field);
        }
        return;
      }
      if (!dictation.isOn()) {
        if (isUndoKey(e) && dictation.undoes()) {
          swallow();
          dictation.untidy();
        }
        // It may be on its way, and then the box is empty.
        if (e.key === "Enter") dictation.keep();
        return;
      }
      // In another box by now, with only the words still to come: the key is that box's.
      if (fieldOf(document.activeElement) !== dictation.field()) return dictation.leave();
      switch (meansWhileListening(e)) {
        case "stop":
          swallow();
          // Escape is out of the tidying up too. Enter waits for it.
          if (dictation.isTidying() && e.key === "Escape") dictation.leave();
          else dictation.stop();
          break;
        case "drop":
          dictation.leave();
          break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isLetterKey(e, "d")) letter = null;
      else if (e.key === "Meta" && letter) letter = "maybe";
      if (held === null || !isReleaseOf(e)) return;
      if (Date.now() - held >= HOLD_MS) dictation.stop();
      held = null;
    };
    const onPress = (e: Event) => {
      if (dictation.isOn() && !host.current?.contains(e.target as Node)) dictation.leave();
    };
    const onCompose = () => dictation.leave();
    // Out of the box, or out of the window. The system's question whether PM may use the microphone takes
    // PM out of the front too, so before the first sound that ends nothing.
    const onLeave = () =>
      setTimeout(() => {
        if (!document.hasFocus()) {
          held = null;
          letter = null;
        }
        if (!dictation.isOn()) return;
        if (!document.hasFocus()) {
          if (dictation.hasHeard()) dictation.stop();
        } else if (fieldOf(document.activeElement) !== dictation.field()) dictation.leave();
      });
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("compositionstart", onCompose, true);
    window.addEventListener("focusout", onLeave, true);
    window.addEventListener("blur", onLeave);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("compositionstart", onCompose, true);
      window.removeEventListener("focusout", onLeave, true);
      window.removeEventListener("blur", onLeave);
    };
  }, [host, dictation]);
}
