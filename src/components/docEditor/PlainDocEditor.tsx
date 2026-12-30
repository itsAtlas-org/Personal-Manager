// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Markdown view's box, with the same keys as the page. What each does to the text is
// lib/docEditor/plainEditing.ts's; here it is typed into the box as the person would, so the box's own
// Undo takes it back with everything else.

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { keydownHandler } from "prosemirror-keymap";
import type { EditorView } from "prosemirror-view";

import type { FormatKey } from "../../lib/docEditor/editing";
import {
  type PlainEdit,
  plainEnter,
  plainFormat,
  plainIndent,
  plainState,
  plainTick,
} from "../../lib/docEditor/plainEditing";
import type { DocumentSession } from "../../lib/docEditor/session";
import { IS_MAC } from "../../lib/setupGuide";
import { Textarea } from "../ui";

export interface PlainDocHandle {
  focus: () => void;
  /** Change the text by what `edit` makes of it and of what is chosen in it. */
  run: (edit: (text: string, from: number, to: number) => PlainEdit | null) => void;
  press: (key: FormatKey) => void;
}

interface Props {
  session: DocumentSession;
  label: string;
  autoFocus: boolean;
  /** F10: put focus in the toolbar. */
  onToolbar: () => void;
  /** Ctrl or Cmd and K. */
  onLink: () => void;
  /** The cursor or the selection is somewhere else. */
  onSelect: (from: number, to: number) => void;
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

export function PlainDocEditor(props: Props) {
  const { session, label, autoFocus, onToolbar, onLink, onSelect, ref } = props;
  const box = useRef<HTMLTextAreaElement>(null);

  // The box starts with the cursor at the end of the text; the page starts at its beginning.
  useLayoutEffect(() => {
    box.current?.setSelectionRange(0, 0);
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
  useImperativeHandle(ref, () => ({ focus: () => box.current?.focus(), run, press }));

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

  function onKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    // The Enter that ends an input method's composition picks the words, nothing more.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const mod = IS_MAC ? e.metaKey : e.ctrlKey;
    if (e.key === "F10" && !e.shiftKey && !mod) {
      e.preventDefault();
      onToolbar();
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
      // Not the command palette's: the key is the link's while the cursor is in the text.
      e.preventDefault();
      e.stopPropagation();
      onLink();
    } else if (
      // The same names as the page's keys (lib/docEditor/editing.ts), read the same way.
      keydownHandler({
        "Mod-b": key("bold"),
        "Mod-i": key("italic"),
        "Mod-Shift-x": key("strike"),
        "Mod-e": key("code"),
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
    <Textarea
      ref={box}
      aria-label={label}
      autoFocus={autoFocus}
      spellCheck
      className="h-full font-mono"
      value={session.plain}
      onKeyDown={onKeyDown}
      onSelect={(e) => onSelect(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)}
      onChange={(e) => session.setPlain(e.target.value)}
    />
  );
}
