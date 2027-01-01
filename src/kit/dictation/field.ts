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

/** Whether a passage that follows `before` begins without a space: Chinese and Japanese have none, and their
 *  marks are as wide as a letter with the space already in them. */
export const isClose = (before: string, passage: string): boolean =>
  /[，。？！、；：]$/.test(before) ||
  (/[\u3040-\u30ff\u3400-\u9fff]$/.test(before) && /^[\u3040-\u30ff\u3400-\u9fff]/.test(passage));

/** Passages as one text. */
export const joined = (passages: string[]): string =>
  passages.reduce((all, p) => (all ? all + (isClose(all, p) ? "" : " ") + p : p), "");

/** An editor may keep a space as one that doesn't break. */
const plain = (text: string): string => text.replace(/\u00a0/g, " ");

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Writes a session's words into `field`, from where the cursor is. */
export class Writer {
  /** The passage that may still change, as it stands left of the cursor. */
  private tail = "";
  /** All that went in, which ends with it. */
  private all = "";
  /** The same as it was spoken, once a clean text has its place. */
  private spoken: string | null = null;
  /** All that stood in the box right after that. */
  private then = "";
  /** Where it begins, in a typed box. */
  private readonly from: number;
  /** What goes before the next word: a space, and a full stop held back. */
  private lead: string;
  private readonly isLine: boolean;
  /** Whether any word went in. */
  wrote = false;

  constructor(readonly field: Field) {
    this.isLine = isInput(field);
    this.from = 0;
    if (isTyped(field)) {
      const at = field.selectionStart ?? field.value.length;
      this.from = at;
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
      settled += this.leadTo(words, settled) + words;
      this.lead = `${held} `;
    }
    const tail = saying && this.leadTo(saying, settled) + this.hold(saying)[0];
    if (!this.replace(this.tail, settled + tail)) return false;
    this.all = this.all.slice(0, this.all.length - this.tail.length) + settled + tail;
    this.tail = tail;
    return true;
  }

  /** Puts a clean text in the place of all that was said. False when that isn't there any more, or was clean
   *  already. */
  tidy(text: string): boolean {
    const clean = (this.all.startsWith(" ") ? " " : "") + this.hold(oneLine(text))[0];
    if (!this.wrote || clean === this.all || !this.fits(clean)) return false;
    if (!this.replace(this.all, clean)) return false;
    this.spoken = this.all;
    this.all = clean;
    this.tail = "";
    this.then = this.text();
    return true;
  }

  /** What was said, before a clean text took its place. */
  get asSpoken(): string {
    return (this.spoken ?? this.all).trim();
  }

  /** Whether the box's own undo has brought back what was said. */
  get isUndone(): boolean {
    const { spoken, all } = this;
    if (spoken === null || this.places(spoken).length === 0) return false;
    // The clean text may be a piece of the other.
    return spoken.includes(all) || this.places(all).length === 0;
  }

  /** Nothing in the box has changed since the clean text went in. */
  get isLatest(): boolean {
    return this.spoken !== null && this.text() === this.then;
  }

  /** Puts back what was said, wherever the user is in the box by now, and leaves them there. False when the
   *  clean text isn't there any more as it was, or stands there twice. */
  untidy(): boolean {
    const { field, spoken, all } = this;
    const at = spoken !== null && this.fits(spoken) ? this.place() : null;
    if (spoken === null || !at) return false;
    const moved = (offset: number) => {
      if (offset <= at.from) return offset;
      return offset >= at.from + all.length ? offset + spoken.length - all.length : null;
    };
    if (isTyped(field)) {
      const { selectionStart: start, selectionEnd: end } = field;
      field.setSelectionRange(at.from, at.from + all.length);
      this.insert(spoken);
      const [from, to] = [moved(start ?? 0), moved(end ?? 0)];
      if (from !== null && to !== null) field.setSelectionRange(from, to);
    } else if (at.node) {
      const selection = field.ownerDocument.getSelection();
      const cursor = this.cursor();
      const here = cursor?.node === at.node;
      const to = cursor && here ? moved(cursor.offset) : (cursor?.offset ?? null);
      const node = cursor?.node ?? at.node;
      const length = node.length + (here ? spoken.length - all.length : 0);
      selection?.setBaseAndExtent(at.node, at.from, at.node, at.from + all.length);
      this.insert(spoken);
      // Where the editor has kept that text as one.
      if (to !== null && node.isConnected && node.length === length) selection?.collapse(node, to);
    }
    this.all = spoken;
    this.spoken = null;
    return true;
  }

  /** Whether `next` has room in place of what was said. A box cuts off what is too long for it. */
  private fits(next: string): boolean {
    if (!isTyped(this.field) || this.field.maxLength < 0) return true;
    return this.field.value.length - this.all.length + next.length <= this.field.maxLength;
  }

  /** Everywhere `all` stands. */
  private places(all: string): { node: Text | null; from: number }[] {
    const { field } = this;
    const found: { node: Text | null; from: number }[] = [];
    if (!all) return found;
    const look = (text: string, node: Text | null) => {
      for (let from = text.indexOf(all); from >= 0; from = text.indexOf(all, from + 1)) {
        found.push({ node, from });
      }
    };
    if (isTyped(field)) look(field.value, null);
    else {
      const texts = field.ownerDocument.createTreeWalker(field, NodeFilter.SHOW_TEXT);
      while (texts.nextNode())
        look(plain((texts.currentNode as Text).data), texts.currentNode as Text);
    }
    return found;
  }

  /** Where the text that was put in last stands: where that was, right before the cursor, or the only place. */
  private place(): { node: Text | null; from: number } | null {
    const all = this.places(this.all);
    const cursor = isTyped(this.field) ? null : this.cursor();
    const from = cursor ? cursor.offset - this.all.length : this.from;
    const mine = all.find((at) => at.node === (cursor?.node ?? null) && at.from === from);
    return mine ?? (all.length === 1 ? all[0] : null);
  }

  /** The words are over: a space, when they went in right before a word. */
  end(): void {
    // The user may have put the cursor somewhere else since.
    const behind = this.all !== "" && this.before().endsWith(this.all);
    if (behind && /^[\p{L}\p{N}]/u.test(this.after())) this.insert(" ");
  }

  /** In a box of one line (a title, a search) a full stop at the end is left out until more follows. */
  private hold(passage: string): [words: string, held: string] {
    return this.isLine && /[^.]\.$|。$/.test(passage)
      ? [passage.slice(0, -1), passage.slice(-1)]
      : [passage, ""];
  }

  /** `lead`, without its space where `words` follow closely. `settled` has gone in since the last take. */
  private leadTo(words: string, settled: string): string {
    if (!this.lead.endsWith(" ")) return this.lead;
    const held = this.lead.slice(0, -1);
    const stands = this.before();
    const kept = stands.endsWith(this.tail) ? stands.length - this.tail.length : stands.length;
    const before = stands.slice(0, kept) + settled + held;
    return isClose(before, words) ? held : this.lead;
  }

  /** Puts `next` where `now` stands left of the cursor, leaving alone what they begin with alike. */
  private replace(now: string, next: string): boolean {
    if (next === now) return true;
    // The first words take the place of a selection, as typing does.
    if (this.wrote && !this.before().endsWith(now)) return false;
    let same = 0;
    while (same < next.length && next[same] === now[same]) same++;
    // Never through the middle of a character that takes two.
    if (/[\ud800-\udbff]/.test(next[same - 1] ?? "")) same--;
    const back = now.length - same;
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

  private text(): string {
    return isTyped(this.field) ? this.field.value : plain(this.field.textContent ?? "");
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
