// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Spoken words into a text box (#1268), PM's own or one in the page of a mod that may have words. The words go in as typing does, so the box's own code
// (what is saved, how it grows, its undo) sees nothing new, and nothing here presses Enter.
//
// The engine may still change the passage being said. Only the end that differs is put in again; the user
// has their own text before and after it, and that is never touched. Whether the passage is still where it
// was left is checked before every change: when it isn't (the box's code changed it, the box is full), PM
// stops rather than guess.

/** A box PM's words can go into. */
export type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

/** On a box, or anything around it: no microphone here. For a key, a password, an id, and for the boxes
 *  that ask to type a name before something is deleted. */
const OFF = '[data-dictation="off"]';
const EDITABLE =
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

const isInput = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement;
const isTyped = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  isInput(el) || el instanceof HTMLTextAreaElement;

/** The box `target` is, or is in, when words can go into it. */
export function fieldOf(target: EventTarget | null): Field | null {
  if (!(target instanceof HTMLElement)) return null;
  const el = isTyped(target) ? target : target.closest<HTMLElement>(EDITABLE);
  if (!el || el.closest(OFF)) return null;
  if (!isTyped(el)) return el.getAttribute("aria-readonly") === "true" ? null : el;
  if (el.disabled || el.readOnly) return null;
  if (isInput(el)) {
    if (el.type !== "text" && el.type !== "search") return null;
    if (el.inputMode === "numeric" || el.inputMode === "decimal") return null;
  }
  return el;
}

/** Puts the cursor at the end of what is selected in `field`, so that nothing there is written over. */
export function toSelectionEnd(field: Field): void {
  if (!isTyped(field)) return field.ownerDocument.getSelection()?.collapseToEnd();
  const end = field.selectionEnd ?? field.value.length;
  field.setSelectionRange(end, end);
}

/** Whether `before`, what stands left of the cursor, asks for a space before a word. */
const asksForSpace = (before: string): boolean =>
  before !== "" && !/[\s([{"'“‘«/\-—–@#]$/.test(before);

/** An editor may keep a space as one that doesn't break. */
const plain = (text: string): string => text.replace(/\u00a0/g, " ");

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Writes a session's words into `field`, from where the cursor is. */
export class Writer {
  /** The passage that may still change, as it stands left of the cursor. */
  private tail = "";
  /** What goes before the next word: a space, and a full stop held back. */
  private lead: string;
  private readonly isLine: boolean;
  /** Whether any word went in. */
  wrote = false;

  constructor(readonly field: Field) {
    this.isLine = isInput(field);
    if (isTyped(field)) {
      const at = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? at;
      // The cursor away and back, so undo takes the spoken words and leaves what was typed before them.
      field.setSelectionRange(0, 0);
      field.setSelectionRange(at, end);
    }
    this.lead = asksForSpace(this.before()) ? " " : "";
  }

  /** `done` won't change any more, `text` may. False when the words couldn't go in. */
  take(done: string[], text: string): boolean {
    const passages = done.map(oneLine).filter(Boolean);
    const saying = oneLine(text);
    let settled = "";
    for (const passage of passages) {
      const [words, held] = this.hold(passage);
      settled += this.lead + words;
      this.lead = `${held} `;
    }
    const tail = saying && this.lead + this.hold(saying)[0];
    if (!this.replace(settled + tail)) return false;
    this.tail = tail;
    return true;
  }

  /** The words are over: a space, when they went in right before a word. */
  end(): void {
    if (this.wrote && /^[\p{L}\p{N}]/u.test(this.after())) this.insert(" ");
  }

  /** In a box of one line (a title, a search) a full stop at the end is left out until more follows. */
  private hold(passage: string): [words: string, held: string] {
    return this.isLine && /[^.]\.$/.test(passage) ? [passage.slice(0, -1), "."] : [passage, ""];
  }

  /** Puts `next` where the tail is, leaving alone what they begin with alike. */
  private replace(next: string): boolean {
    if (next === this.tail) return true;
    // The first words take the place of a selection, as typing does.
    if (this.wrote && !this.before().endsWith(this.tail)) return false;
    let same = 0;
    while (same < next.length && next[same] === this.tail[same]) same++;
    // Never through the middle of a character that takes two.
    if (/[\ud800-\udbff]/.test(next[same - 1] ?? "")) same--;
    const back = this.tail.length - same;
    if (back > 0 && !this.select(back)) return false;
    this.wrote = true;
    this.insert(next.slice(same));
    return this.before().endsWith(next);
  }

  private insert(text: string): void {
    const doc = this.field.ownerDocument;
    const typed = text ? doc.execCommand?.("insertText", false, text) : doc.execCommand?.("delete");
    if (typed) return;
    if (!isTyped(this.field)) return;
    const { selectionStart: from, selectionEnd: to } = this.field;
    this.field.setRangeText(text, from ?? 0, to ?? 0, "end");
    this.field.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }),
    );
  }

  /** Selects `back` characters left of the cursor. */
  private select(back: number): boolean {
    if (isTyped(this.field)) {
      const at = this.field.selectionStart ?? 0;
      if (back > at) return false;
      this.field.setSelectionRange(at - back, at);
      return true;
    }
    const at = this.cursor();
    if (!at || back > at.offset) return false;
    this.field.ownerDocument
      .getSelection()
      ?.setBaseAndExtent(at.node, at.offset - back, at.node, at.offset);
    return true;
  }

  private before(): string {
    if (isTyped(this.field))
      return this.field.value.slice(0, this.field.selectionStart ?? undefined);
    const at = this.cursor();
    return at ? plain(at.node.data.slice(0, at.offset)) : "";
  }

  private after(): string {
    if (isTyped(this.field)) return this.field.value.slice(this.field.selectionEnd ?? undefined);
    const at = this.cursor();
    return at ? at.node.data.slice(at.offset) : "";
  }

  /** The text the cursor is in, in an editor: one run of letters, which typed words stay in. */
  private cursor(): { node: Text; offset: number } | null {
    const selection = this.field.ownerDocument.getSelection();
    if (!selection?.rangeCount || !this.field.contains(selection.anchorNode)) return null;
    const range = selection.getRangeAt(0);
    let node: Node | null = range.startContainer;
    let offset = range.startOffset;
    // Between two parts: the end of the one before, when that is text.
    if (!(node instanceof Text)) {
      node = node.childNodes[offset - 1] ?? null;
      while (node && !(node instanceof Text)) node = node.lastChild;
      offset = node instanceof Text ? node.length : 0;
    }
    return node instanceof Text ? { node, offset } : null;
  }
}
