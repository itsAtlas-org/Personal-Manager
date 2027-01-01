// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The same typing through each library, over the real link, counted. The side that made the code leads; the
// other one does as it is told and reports what it saw.

import { fill, fingerprint, openEditor, paragraphs, turn, type Editor } from "./editor";
import { LIB_IDS, LIBS, type LibId } from "./libs";
import { sampleText, typist } from "./script";
import { pack, type Carrier, type Message } from "./wire";

export interface LibResult {
  lib: LibId;
  /** Both sides ended with the same document each time. Nothing else counts if not. */
  same: boolean;
  /** The words at least were the same, and only the formatting wasn't. */
  sameText: boolean;
  /** Milliseconds from a key pressed here until this side knows that it stands there. */
  keyUsual: number;
  keySlow: number;
  /** Milliseconds the computer is busy with one key, here and there. */
  workHere: number;
  workThere: number;
  /** Bytes sent for one key. */
  keyBytes: number;
  /** After both typed apart: what this side asked and got, and how long until both had it all. */
  apartBytes: number;
  apartMs: number;
  /** The document with its history, and how long it takes to open. */
  storedBytes: number;
  openMs: number;
  fault?: string;
}

/** Keystrokes: one side alone, both at once (each), and apart (each). */
export interface Amount {
  alone: number;
  both: number;
  apart: number;
  gap: number;
  paragraphs: number;
}
export const USUAL: Amount = { alone: 160, both: 160, apart: 400, gap: 25, paragraphs: 60 };

type Note =
  | { t: "ready" }
  /** "I have taken in your change number n, and it took me this long." */
  | { t: "ack"; n: number; ms: number }
  | { t: "type"; count: number; gap: number; seed: number; send: boolean }
  /** "I have typed, and sent this many changes." */
  | { t: "typed"; sent: number }
  | { t: "ask-print" }
  | { t: "print"; print: string; text: string }
  | { t: "ask-missing" }
  | { t: "over" };

type Alike = "same" | "text" | "different";

const WAIT = 30_000;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** One side's half: an editor that isn't shown, the changes it sends, and those it takes in. */
class Half {
  editor!: Editor;
  sent = 0;
  sentBytes = 0;
  taken = 0;
  sending = true;
  /** When each change left, and how long each was on its way there and back. */
  private readonly left = new Map<number, number>();
  readonly trips: number[] = [];
  readonly there: number[] = [];
  private notes: Note[] = [];
  private wake: () => void = () => {};
  private readonly box = document.createElement("div");

  constructor(
    readonly lib: LibId,
    readonly carrier: Carrier,
  ) {
    this.box.style.cssText = "position:fixed;left:-9999px;top:0;width:600px";
    document.body.append(this.box);
  }

  async open(start?: Uint8Array): Promise<void> {
    this.editor = await openEditor(await LIBS[this.lib](), this.box, start);
    this.editor.doc.onChange((bytes) => {
      if (!this.sending) return;
      this.left.set(this.sent++, performance.now());
      this.sentBytes += bytes.length;
      void this.say({ kind: "m-change", lib: this.lib, bytes });
    });
  }

  say(message: Message, channel: "live" | "bulk" = "live"): Promise<void> {
    return this.carrier.send(channel, pack(message));
  }

  tell = (note: Note): Promise<void> => this.say({ kind: "m-note", note });

  async hear(message: Message): Promise<void> {
    if (message.kind === "m-note") {
      const note = message.note as Note;
      if (note.t === "ack") {
        const left = this.left.get(note.n);
        if (left !== undefined) this.trips.push(performance.now() - left);
        this.left.delete(note.n);
        this.there.push(note.ms);
      } else {
        this.notes.push(note);
      }
      this.wake();
    } else if (message.kind === "m-change") {
      const began = performance.now();
      this.editor.doc.apply(message.bytes);
      const before = this.editor.view.state.doc;
      // Loro's binding shows the change in the page's next turn.
      if (this.lib === "loro" && this.editor.view.state.doc === before) await Promise.resolve();
      await this.tell({ t: "ack", n: this.taken++, ms: performance.now() - began });
      this.wake();
    } else if (message.kind === "m-version") {
      const bytes = this.editor.doc.since(message.bytes) ?? new Uint8Array();
      await this.say({ kind: "m-start", lib: this.lib, bytes });
    } else if (message.kind === "m-start") {
      if (this.editor) {
        this.missing = message.bytes;
        this.wake();
      }
    }
  }

  missing: Uint8Array | null = null;

  async until<T>(look: () => T | null | undefined | false): Promise<T> {
    const end = performance.now() + WAIT;
    for (;;) {
      if (this.closed) throw new Error("ended");
      const found = look();
      if (found) return found;
      if (performance.now() > end) throw new Error("the other side didn't answer");
      await Promise.race([new Promise<void>((done) => (this.wake = done)), sleep(250)]);
    }
  }

  next(): Promise<Note> {
    return this.until(() => this.notes.shift());
  }

  note<K extends Note["t"]>(t: K): Promise<Extract<Note, { t: K }>> {
    return this.until(() => {
      const at = this.notes.findIndex((n) => n.t === t);
      return at < 0 ? null : (this.notes.splice(at, 1)[0] as Extract<Note, { t: K }>);
    });
  }

  /** Types, and returns how long each key kept this computer busy. */
  async type(count: number, gap: number, seed: number): Promise<number[]> {
    const key = typist(this.editor.view, seed);
    const work: number[] = [];
    for (let n = 0; n < count; n++) {
      const began = performance.now();
      key();
      work.push(performance.now() - began);
      await (gap ? sleep(gap) : n % 20 === 0 ? turn() : undefined);
    }
    await turn();
    await turn();
    return work;
  }

  /** Asks for everything this side is missing, and takes it in. */
  async fetch(): Promise<number> {
    this.missing = null;
    const version = this.editor.doc.version();
    await this.say({ kind: "m-version", lib: this.lib, bytes: version });
    const bytes = await this.until(() => this.missing);
    if (bytes.length) this.editor.doc.apply(bytes);
    await turn();
    await turn();
    return version.length + bytes.length;
  }

  print(): string {
    return fingerprint(this.editor.view);
  }

  text(): string {
    return paragraphs(this.editor.view).join("\n");
  }

  closed = false;
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.editor?.destroy();
    this.box.remove();
    this.wake();
  }
}

export class DocMeasure {
  private half: Half | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly carrier: Carrier,
    private readonly amount: Amount = USUAL,
  ) {}

  /** One after the other, in the order they came. */
  hear(message: Message): Promise<void> {
    this.queue = this.queue.then(() => this.take(message)).catch(() => {});
    return this.queue;
  }

  private async take(message: Message): Promise<void> {
    if (message.kind === "m-note" && (message.note as Note).t === "over") {
      this.half?.close();
      this.half = null;
      return;
    }
    const half = this.half;
    // A new document while there is none: the other side leads.
    if (message.kind === "m-start" && (!half || half.lib !== message.lib)) {
      half?.close();
      const next = new Half(message.lib, this.carrier);
      this.half = next;
      await next.open(message.bytes);
      void this.follow(next);
      await next.tell({ t: "ready" });
      return;
    }
    await half?.hear(message);
  }

  private async follow(half: Half): Promise<void> {
    try {
      for (;;) {
        const note = await half.next();
        if (note.t === "type") {
          half.sending = note.send;
          const before = half.sent;
          await half.type(note.count, note.gap, note.seed);
          await half.tell({ t: "typed", sent: half.sent - before });
        } else if (note.t === "ask-missing") {
          await half.fetch();
          half.sending = true;
          await half.tell({ t: "ready" });
        } else if (note.t === "ask-print") {
          await half.tell({ t: "print", print: half.print(), text: half.text() });
        }
      }
    } catch {
      // The leading side says what went wrong.
    }
    half.close();
    if (this.half === half) this.half = null;
  }

  /** The leading side's run through all three. */
  async run(progress: (lib: LibId) => void): Promise<LibResult[]> {
    const out: LibResult[] = [];
    for (const lib of LIB_IDS) {
      progress(lib);
      // Whatever an earlier run left open on the other side.
      await this.carrier
        .send("live", pack({ kind: "m-note", note: { t: "over" } }))
        .catch(() => {});
      const half = new Half(lib, this.carrier);
      this.half = half;
      try {
        out.push(await this.one(half));
      } catch (error) {
        out.push({ ...EMPTY, lib, fault: String((error as Error).message ?? error) });
      }
      await half.tell({ t: "over" }).catch(() => {});
      half.close();
      this.half = null;
      await sleep(300);
    }
    return out;
  }

  private async one(half: Half): Promise<LibResult> {
    const { alone, both, apart, gap } = this.amount;
    const ended: Alike[] = [];
    half.sending = false;
    await half.open();
    fill(half.editor.view, sampleText(this.amount.paragraphs, 11));
    await turn();
    await turn();
    half.sending = true;
    await half.say({ kind: "m-start", lib: half.lib, bytes: half.editor.doc.whole() });
    await half.note("ready");
    await this.level(half);

    // This side types, the other one watches.
    const atStart = [half.sent, half.sentBytes];
    half.trips.length = half.there.length = 0;
    const work = await half.type(alone, gap, 1);
    await half.until(() => half.trips.length >= half.sent - atStart[0]);
    const [trips, there] = [[...half.trips], [...half.there]];
    const keyBytes = (half.sentBytes - atStart[1]) / alone;
    ended.push(await this.alike(half));

    // Both type.
    const taken = half.taken;
    await half.tell({ t: "type", count: both, gap, seed: 2, send: true });
    await half.type(both, gap, 3);
    const { sent } = await half.note("typed");
    await half.until(() => half.taken >= taken + sent);
    ended.push(await this.alike(half));

    // Both type with the link closed, and then meet.
    half.sending = false;
    await half.tell({ t: "type", count: apart, gap: 0, seed: 4, send: false });
    await half.type(apart, 0, 5);
    await half.note("typed");
    const began = performance.now();
    const apartBytes = await this.level(half);
    const apartMs = performance.now() - began;
    half.sending = true;
    ended.push(await this.alike(half));

    const stored = half.editor.doc.whole();
    const openMs = await timeToOpen(half.lib, stored);
    return {
      lib: half.lib,
      same: ended.every((e) => e === "same"),
      sameText: ended.every((e) => e !== "different"),
      keyUsual: at(trips, 0.5),
      keySlow: at(trips, 0.95),
      workHere: at(work, 0.5),
      workThere: at(there, 0.5),
      keyBytes,
      apartBytes,
      apartMs,
      storedBytes: stored.length,
      openMs,
    };
  }

  /** Brings both sides to the same document, and returns how many bytes this side had to fetch. */
  private async level(half: Half): Promise<number> {
    await half.tell({ t: "ask-missing" });
    const bytes = await half.fetch();
    await half.note("ready");
    // Taking something in may itself have been an edit.
    await half.fetch();
    return bytes;
  }

  private async alike(half: Half): Promise<Alike> {
    let text = "";
    // What a binding adds on its own account comes a moment later.
    for (let attempt = 0; attempt < 8; attempt++) {
      await half.tell({ t: "ask-print" });
      const other = await half.note("print");
      if (other.print === half.print()) return "same";
      text = other.text;
      await sleep(250);
    }
    return text === half.text() ? "text" : "different";
  }
}

async function timeToOpen(id: LibId, stored: Uint8Array): Promise<number> {
  const lib = await LIBS[id]();
  const times: number[] = [];
  for (let n = 0; n < 5; n++) {
    const began = performance.now();
    const editor = await openEditor(lib, document.createElement("div"), stored);
    times.push(performance.now() - began);
    editor.destroy();
  }
  return at(times, 0.5);
}

const EMPTY: LibResult = {
  lib: "yjs",
  same: false,
  sameText: false,
  keyUsual: 0,
  keySlow: 0,
  workHere: 0,
  workThere: 0,
  keyBytes: 0,
  apartBytes: 0,
  apartMs: 0,
  storedBytes: 0,
  openMs: 0,
};

function at(values: number[], part: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.round((sorted.length - 1) * part)] ?? 0;
}

/** What is compared, and the least that makes a difference: below it, nobody would notice. */
export const COMPARED: { key: keyof LibResult & string; floor: number }[] = [
  { key: "keyUsual", floor: 5 },
  { key: "workHere", floor: 2 },
  { key: "workThere", floor: 2 },
  { key: "keyBytes", floor: 50 },
  { key: "apartBytes", floor: 2_000 },
  { key: "storedBytes", floor: 10_000 },
  { key: "openMs", floor: 10 },
];

/** The best over all, the least first. Each measure counts as how many times worse it is than the best one,
 *  and they are joined so that twice as good in one and twice as bad in another come out even. A library
 *  that ended with two different documents isn't in the list. */
export function ranked(results: LibResult[]): { lib: LibId; times: number }[] {
  const fit = results.filter((r) => r.same && !r.fault);
  const value = (r: LibResult, { key, floor }: (typeof COMPARED)[number]) =>
    Math.max(r[key] as number, floor);
  return fit
    .map((r) => {
      const logs = COMPARED.map((c) =>
        Math.log(value(r, c) / Math.min(...fit.map((other) => value(other, c)))),
      );
      return { lib: r.lib, times: Math.exp(logs.reduce((sum, l) => sum + l, 0) / logs.length) };
    })
    .sort((a, b) => a.times - b.times);
}
