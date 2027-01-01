// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The documents two people type in, one for each library. While the link is open every keystroke goes
// over. After a time apart both sides first compare what each of them changed, so that a clash is shown,
// and then bring their documents together.

import { clashes, edits, alike, type Clash, type Edit } from "./clash";
import { fill, openEditor, paragraphs, turn, type Editor } from "./editor";
import { LIB_IDS, LIBS, type LibId } from "./libs";
import { pack, type Carrier, type Message } from "./wire";

export interface OpenClash extends Clash {
  id: string;
  lib: LibId;
  /** What was chosen, and where. */
  settled?: { here: boolean; text: string | null };
}

type LiveNote =
  | { type: "edits"; lib: LibId; edits: Edit[] }
  | { type: "settled"; id: string; text: string | null };

interface Shared {
  editor: Editor;
  /** The paragraphs when the two last had the same document. What was under way as the link closed is
   *  counted as shared: good enough for a trial, not for PM, which has to go by confirmed versions. */
  base: string[];
  /** Since the link opened, this side has heard what the other one changed and has taken it in. Until then
   *  `base` stays as it is: the link may close again in between. */
  level: boolean;
}

export class LiveDocs {
  private readonly docs = new Map<LibId, Shared>();
  private open = false;
  /** What this side changed while apart, until the other side's list has come. */
  private readonly mine = new Map<LibId, Edit[]>();
  readonly found: OpenClash[] = [];
  private queue: Promise<void> = Promise.resolve();
  /** What came before this side knew that the link is open. */
  private early: Message[] = [];

  constructor(
    private readonly carrier: Carrier,
    private readonly place: (lib: LibId) => HTMLElement,
    private readonly changed: () => void,
  ) {}

  has(lib: LibId): boolean {
    return this.docs.has(lib);
  }

  /** The side that made the code has the documents first, before it makes the code. */
  async begin(texts: string[]): Promise<void> {
    for (const id of LIB_IDS) {
      const editor = await this.add(id);
      fill(editor.view, texts);
      await turn();
    }
  }

  private async add(id: LibId, start?: Uint8Array): Promise<Editor> {
    const lib = await LIBS[id]();
    const editor = await openEditor(lib, this.place(id), start);
    editor.doc.onChange((bytes) => void this.say({ kind: "change", lib: id, bytes }));
    this.docs.set(id, { editor, base: [], level: false });
    this.changed();
    return editor;
  }

  private async say(message: Message, channel: "live" | "bulk" = "live"): Promise<void> {
    if (!this.open) return;
    // A link that closed in between: both sides compare again once it is back.
    await this.carrier.send(channel, pack(message)).catch(() => {});
  }

  /** Call it each time the link opens or closes. */
  setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    if (!open) {
      this.early = [];
      for (const shared of this.docs.values()) {
        if (shared.level) shared.base = paragraphs(shared.editor.view);
        shared.level = false;
      }
      return;
    }
    for (const lib of LIB_IDS) {
      const shared = this.docs.get(lib);
      if (shared?.base.length) {
        const list = edits(shared.base, paragraphs(shared.editor.view));
        this.mine.set(lib, list);
        void this.say({ kind: "live-note", note: { type: "edits", lib, edits: list } });
      }
      const bytes = shared?.editor.doc.version() ?? new Uint8Array();
      void this.say({ kind: "version", lib, bytes });
    }
    for (const message of this.early.splice(0)) void this.hear(message);
  }

  /** One after the other: a document may still be opening when its first change comes. */
  hear(message: Message): Promise<void> {
    if (!this.open) {
      this.early.push(message);
      return Promise.resolve();
    }
    this.queue = this.queue
      .then(() => this.take(message))
      .catch((error: unknown) => console.error(error));
    return this.queue;
  }

  private async take(message: Message): Promise<void> {
    if (message.kind === "live-note") return this.note(message.note as LiveNote);
    if (!("lib" in message)) return;
    const shared = this.docs.get(message.lib);
    if (message.kind === "start") {
      if (shared) return;
      const { doc } = await this.add(message.lib, message.bytes);
      this.docs.get(message.lib)!.level = true;
      // Opening a document can be an edit in itself (Loro's binding makes one).
      await this.say({ kind: "missing", lib: message.lib, bytes: doc.whole() });
    } else if (message.kind === "version" && shared) {
      const bytes = message.bytes.length
        ? shared.editor.doc.since(message.bytes)
        : shared.editor.doc.whole();
      const kind = message.bytes.length ? "missing" : "start";
      // Said even if nothing is missing: it is how the other side knows that it has everything.
      await this.say({ kind, lib: message.lib, bytes: bytes ?? new Uint8Array() });
    } else if ((message.kind === "change" || message.kind === "missing") && shared) {
      if (message.bytes.length) shared.editor.doc.apply(message.bytes);
      if (message.kind === "missing") shared.level = true;
      // An open clash shows what the library made of the two edits.
      if (this.found.some((c) => !c.settled)) setTimeout(this.changed, 0);
    }
  }

  private note(note: LiveNote): void {
    if (note.type === "edits") {
      const mine = this.mine.get(note.lib) ?? [];
      this.mine.delete(note.lib);
      for (const clash of clashes(mine, note.edits)) {
        // The same name on both sides.
        const id = `${note.lib} ${clash.at} ${[clash.mine, clash.theirs].map(String).sort().join("|")}`;
        if (!this.found.some((c) => c.id === id)) this.found.push({ ...clash, id, lib: note.lib });
      }
    } else {
      const clash = this.found.find((c) => c.id === note.id);
      if (clash && !clash.settled) clash.settled = { here: false, text: note.text };
    }
    this.changed();
  }

  /** The paragraph as the library joined it, which is where a choice goes. */
  joined(clash: OpenClash): { text: string; from: number; to: number } | null {
    const view = this.docs.get(clash.lib)?.editor.view;
    if (!view) return null;
    const both = [clash.mine, clash.theirs, clash.was].filter((t) => t !== null);
    let best: { text: string; from: number; to: number } | null = null;
    let top = 0.3;
    view.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      const like = Math.max(...both.map((text) => alike(text, node.textContent)));
      if (like > top) {
        top = like;
        best = { text: node.textContent, from: pos, to: pos + node.nodeSize };
      }
      return false;
    });
    return best;
  }

  /** `text`: what the paragraph shall say. Null takes it out. Undefined leaves it as it was joined. */
  settle(clash: OpenClash, text: string | null | undefined): void {
    const view = this.docs.get(clash.lib)?.editor.view;
    const joined = this.joined(clash);
    if (view && text !== undefined) {
      const { schema, tr, doc } = view.state;
      const made =
        text === null ? [] : [schema.nodes.paragraph.create(null, schema.text(text || " "))];
      const [from, to] = joined ? [joined.from, joined.to] : [doc.content.size, doc.content.size];
      view.dispatch(tr.replaceWith(from, to, made));
    }
    const said = text === undefined ? (joined?.text ?? null) : text;
    clash.settled = { here: true, text: said };
    void this.say({ kind: "live-note", note: { type: "settled", id: clash.id, text: said } });
    this.changed();
  }
}
