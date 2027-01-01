// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Markdown view's box, with the same keys as the page. What each does to the text is
// lib/docEditor/plainEditing.ts's; here it is typed into the box as the person would, so the box's own
// Undo takes it back with everything else.

import {
  Fragment,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { keydownHandler } from "prosemirror-keymap";
import type { EditorView } from "prosemirror-view";

import { pasted, pastedMarkdown } from "../../lib/docEditor/clipboard";
import type { FormatKey } from "../../lib/docEditor/editing";
import {
  type PlainEdit,
  plainEnter,
  plainFormat,
  plainIndent,
  plainState,
  plainTick,
} from "../../lib/docEditor/plainEditing";
import { MOST_MARKED, type Spot } from "../../lib/docEditor/find";
import type { DocumentSession } from "../../lib/docEditor/session";
import { picturesPasted } from "../../lib/pictures";
import { IS_MAC } from "../../lib/setupGuide";
import { Textarea } from "../ui";

export interface PlainDocHandle {
  focus: () => void;
  /** Change the text by what `edit` makes of it and of what is chosen in it. */
  run: (edit: (text: string, from: number, to: number) => PlainEdit | null) => void;
  press: (key: FormatKey) => void;
  /** Make this change, with focus left where it is: in the find line. */
  put: (edit: PlainEdit) => void;
  /** Select this and bring it into view, with focus left where it is: in the find line. */
  show: (spot: Spot) => void;
}

interface Props {
  session: DocumentSession;
  label: string;
  autoFocus: boolean;
  /** F10: put focus in the toolbar. */
  onToolbar: () => void;
  /** Ctrl or Cmd and K. */
  onLink: () => void;
  /** Something was pasted that has no words: the pictures in it, if it has any. */
  onPictures: (pasted: Promise<Blob[]>) => void;
  /** The cursor or the selection is somewhere else. */
  onSelect: (from: number, to: number) => void;
  /** How large the text is shown, 1 being its own size. */
  zoom: number;
  /** What Find has found in the text, and which of it is chosen (-1: none). */
  found: { text: string; spots: readonly Spot[]; now: number } | null;
  ref?: Ref<PlainDocHandle>;
}

/** Type `edit` into the box. */
function put(box: HTMLTextAreaElement, edit: PlainEdit, session: DocumentSession): void {
  // Only what differs, so Undo shows the change and not the whole paragraph chosen.
  const was = box.value.slice(edit.from, edit.to);
  const { insert } = edit;
  let head = 0;
  while (head < was.length && was[head] === insert[head]) head++;
  let tail = 0;
  const most = Math.min(was.length, insert.length) - head;
  while (tail < most && was[was.length - 1 - tail] === insert[insert.length - 1 - tail]) tail++;
  const from = edit.from + head;
  const to = edit.to - tail;
  const words = insert.slice(head, insert.length - tail);
  box.focus();
  if (words || from < to) {
    box.setSelectionRange(from, to);
    // The one way to change a box that its Undo knows of. An engine without it still gets the text.
    const typed = words
      ? document.execCommand?.("insertText", false, words)
      : document.execCommand?.("delete");
    if (!typed) {
      box.setRangeText(words, from, to);
      session.setPlain(box.value);
    }
  }
  box.setSelectionRange(edit.select[0], edit.select[1]);
}

/** How far down the box `at` is, by a copy of the box that ends there: a box doesn't scroll to what is
 *  selected in it. */
function heightAt(box: HTMLTextAreaElement, at: number): number {
  const copy = box.cloneNode() as HTMLTextAreaElement;
  copy.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.tabIndex = -1;
  copy.className = `${box.className} invisible absolute`;
  copy.style.width = `${box.offsetWidth}px`;
  copy.style.height = "0";
  copy.value = box.value.slice(0, at);
  box.parentElement!.append(copy);
  const height = copy.scrollHeight;
  copy.remove();
  return height;
}

/** The marks on what was found: the same words behind the box's own, seen through. A box can't mark words,
 *  and shows no selection while focus is in the find line. */
function FoundMarks(props: {
  box: HTMLTextAreaElement;
  found: Props["found"] & {};
  fontSize: string;
}) {
  const { box, found, fontSize } = props;
  const under = useRef<HTMLDivElement>(null);
  const { text, spots, now } = found;
  // The box's lines are as wide as it is without its scroll bar.
  const [width, setWidth] = useState(box.clientWidth);
  useLayoutEffect(() => {
    const follow = () => {
      if (under.current) under.current.scrollTop = box.scrollTop;
    };
    const measure = () => setWidth(box.clientWidth);
    follow();
    measure();
    box.addEventListener("scroll", follow);
    const sizes = new ResizeObserver(measure);
    sizes.observe(box);
    return () => {
      box.removeEventListener("scroll", follow);
      sizes.disconnect();
    };
  }, [box, text, fontSize]);
  const shown = spots.length > MOST_MARKED ? spots.slice(Math.max(now, 0), now + 1) : spots;
  return (
    <div
      ref={under}
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-px left-px overflow-hidden whitespace-pre-wrap px-3 py-2 font-mono text-sm break-words text-transparent"
      style={{ width, fontSize }}
    >
      {shown.map((s, i) => (
        <Fragment key={s.from}>
          {text.slice(i ? shown[i - 1].to : 0, s.from)}
          <span className={s === spots[now] ? "pm-doc-found-now" : "pm-doc-found"}>
            {text.slice(s.from, s.to)}
          </span>
        </Fragment>
      ))}
      {/* The rest, so it scrolls as far as the box does. */}
      {`${text.slice(shown.length ? shown[shown.length - 1].to : 0)}\n`}
    </div>
  );
}

export function PlainDocEditor(props: Props) {
  const { session, label, autoFocus, onToolbar, onLink, onPictures, onSelect, zoom, found, ref } =
    props;
  const fontSize = `${0.875 * zoom}rem`;
  const box = useRef<HTMLTextAreaElement>(null);
  /** The paste to come is Ctrl+Shift+V. */
  const shift = useRef(false);
  const [shownBox, setShownBox] = useState<HTMLTextAreaElement | null>(null);

  // The box starts with the cursor at the end of the text; the page starts at its beginning.
  useLayoutEffect(() => {
    box.current?.setSelectionRange(0, 0);
    setShownBox(box.current);
  }, []);

  const run: PlainDocHandle["run"] = (edit) => {
    const el = box.current;
    if (!el) return;
    const done = edit(el.value, el.selectionStart, el.selectionEnd);
    if (done) put(el, done, session);
    else el.focus();
    onSelect(el.selectionStart, el.selectionEnd);
  };
  const press = (key: FormatKey) => {
    if (key === "undo" || key === "redo") {
      box.current?.focus();
      if (key === "undo") document.execCommand?.("undo");
      else document.execCommand?.("redo");
    } else run((text, from, to) => plainFormat(text, from, to, key));
  };
  const replace = (edit: PlainEdit) => {
    const had = document.activeElement;
    run(() => edit);
    if (had instanceof HTMLElement) had.focus();
  };
  const show = ({ from, to }: Spot) => {
    const el = box.current;
    if (!el) return;
    el.setSelectionRange(from, to);
    const at = heightAt(el, from);
    const shown = at > el.scrollTop + 40 && at < el.scrollTop + el.clientHeight;
    if (!shown) el.scrollTop = at - el.clientHeight / 2;
    onSelect(from, to);
  };
  useImperativeHandle(ref, () => ({
    focus: () => box.current?.focus(),
    run,
    press,
    put: replace,
    show,
  }));

  const key = (name: FormatKey) => () => {
    press(name);
    return true;
  };
  /** Take the key only where there is something for it to do. */
  const where = (edit: Parameters<typeof run>[0]) => () => {
    const el = box.current!;
    const done = edit(el.value, el.selectionStart, el.selectionEnd);
    if (!done) return false;
    run(() => done);
    return true;
  };
  const tab = (dir: 1 | -1) => () => {
    if (where((text, from, to) => plainIndent(text, from, to, dir))()) return true;
    // In a list the key is the list's, also where the item can't move.
    const el = box.current!;
    const { bullet, number, checkbox } = plainState(
      el.value,
      el.selectionStart,
      el.selectionEnd,
    ).pressed;
    return bullet || number || checkbox;
  };

  /** Formatting comes in as the Markdown for it, unless the words alone were asked for. */
  function onPaste(e: ReactClipboardEvent<HTMLTextAreaElement>) {
    const wordsOnly = shift.current;
    shift.current = false;
    const pictures = session.onlyText ? null : picturesPasted(e.clipboardData);
    if (pictures) {
      e.preventDefault();
      onPictures(pictures);
      return;
    }
    const { html } = pasted(e.clipboardData);
    const words = wordsOnly || session.onlyText ? null : pastedMarkdown(html);
    if (words == null) return;
    e.preventDefault();
    run((_text, from, to) => {
      const end = from + words.length;
      return { from, to, insert: words, select: [end, end] };
    });
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    // The Enter that ends an input method's composition picks the words, nothing more.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const mod = IS_MAC ? e.metaKey : e.ctrlKey;
    shift.current = e.shiftKey && mod && e.key.toLowerCase() === "v";
    if (e.key === "F10" && !e.shiftKey && !mod) {
      e.preventDefault();
      onToolbar();
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      // Not the command palette's: the key is the link's while the cursor is in the text.
      e.preventDefault();
      e.stopPropagation();
      if (!session.onlyText) onLink();
    } else if (
      // In a plain text file the keys type nothing: a star there is a star.
      !session.onlyText &&
      // The same names as the page's keys (lib/docEditor/editing.ts), read the same way.
      keydownHandler({
        "Mod-b": key("bold"),
        "Mod-i": key("italic"),
        "Mod-u": key("underline"),
        "Mod-Shift-x": key("strike"),
        "Mod-,": key("sub"),
        "Mod-.": key("sup"),
        "Mod-\\": key("clear"),
        "Mod-e": key("code"),
        "Mod-Alt-0": key("paragraph"),
        "Mod-Alt-4": key("h4"),
        "Mod-Alt-5": key("h5"),
        "Mod-Alt-6": key("h6"),
        "Mod-Shift-l": key("left"),
        "Mod-Shift-e": key("center"),
        "Mod-Shift-r": key("right"),
        "Mod-Shift-j": key("justify"),
        "Mod-]": key("indent"),
        "Mod-[": key("outdent"),
        "Mod-Alt-1": key("h1"),
        "Mod-Alt-2": key("h2"),
        "Mod-Alt-3": key("h3"),
        "Mod-Shift-8": key("bullet"),
        "Mod-Shift-7": key("number"),
        "Mod-Shift-9": key("checkbox"),
        "Mod-Enter": where(plainTick),
        Enter: where((text, from, to) => (from === to ? plainEnter(text, from) : null)),
        Tab: tab(1),
        "Shift-Tab": tab(-1),
      })({} as EditorView, e.nativeEvent)
    ) {
      e.preventDefault();
    }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <Textarea
        ref={box}
        aria-label={label}
        autoFocus={autoFocus}
        spellCheck
        className="h-full font-mono"
        style={{ fontSize }}
        data-zoom-scroll
        value={session.plain}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onSelect={(e) => onSelect(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)}
        onChange={(e) => session.setPlain(e.target.value)}
      />
      {found && shownBox && <FoundMarks box={shownBox} found={found} fontSize={fontSize} />}
    </div>
  );
}
