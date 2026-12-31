// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The desk the map asks for its data at, square by square. It stands between the drawing library, which
// asks for a screenful at a time and changes its mind as the map moves, and PM, which takes a few calls at
// once.
//
// - Closed until PM has said what there is to draw from, and with it whose map it is. From then on it asks
//   whether PM streams or not: what is on this computer PM gives either way, and without the person's yes it
//   asks nobody else (src/kit/mapData.ts).
// - At most `MOST_OUT` calls are out at a time (PM allows 12). The rest wait in order, and a square nobody
//   wants any more is dropped before it is asked for.
// - A square is asked for once however many want it, and the last few answers are kept: closer than the
//   deepest data, up to sixteen parts of the screen are cut from the same square.
// - A square that isn't on this computer, or that PM won't stream, stays so until PM says that something
//   changed, so it isn't asked for again before that. While an area comes in PM says nothing of each square,
//   so then one that wasn't here is asked for whenever the map next wants it.
// - PM also counts calls by the second. When it says "too fast", the call goes back to the front of the
//   queue and the whole desk waits a moment: that is the desk's own haste, not a failure.
// - A call that failed is made once more, a little later. After that the square has failed; it is asked
//   for again when the map next wants it.

import { CODE, PmAnswerError, PmError, type TileAnswer, type TileId } from "../lib/pm";
import { say } from "../../../../src/kit/lib/words";

/** Calls out at once: under PM's own limit of 12, with room for the page's other calls. */
export const MOST_OUT = 8;
/** How long a failed call waits before its one retry. */
export const RETRY_MS = 1500;
/** How long the desk waits when PM says "too fast", and how often a call may be told so before that counts
 *  as a failure like any other. */
export const PAUSE_MS = 500;
const MOST_PAUSES = 5;
/** How many answers with data are kept, the ones used longest ago going first. */
const MOST_KEPT = 24;
/** Squares whose last outcome is remembered. */
const MOST_KNOWN = 4000;

/** Why there is nothing to draw for a square. */
export type Miss = "unavailable" | "held" | "failed";

/** What a square turned out to be. The bytes are shared: copy them before giving them away. */
export type Square =
  { kind: "data"; data: ArrayBuffer } | { kind: "empty" } | { kind: "miss"; why: Miss };

type Outcome = "data" | "empty" | Miss;

export interface Clock {
  set(run: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}

interface Job {
  id: TileId;
  wanted: Set<(square: Square) => void>;
  state: "queued" | "out" | "resting";
  timer: unknown;
  tried: boolean;
  /** How often PM said "too fast" to it. */
  pauses: number;
}

const keyOf = ({ z, x, y }: TileId): string => `${z}/${x}/${y}`;

/** What a request the map took back is refused with; the drawing library knows it by its name. */
const dropped = (): Error => new DOMException(say("The map no longer wants this."), "AbortError");

/** An error that would only happen again. */
const isFinal = (error: PmError): boolean =>
  error.gone ||
  error instanceof PmAnswerError ||
  error.code === CODE.unknownCall ||
  error.code === CODE.badArgs ||
  error.code === CODE.permissionOff;

export class TileDesk {
  private readonly ask: (id: TileId) => Promise<TileAnswer>;
  private readonly clock: Clock;
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private readonly kept = new Map<string, ArrayBuffer>();
  private readonly outcomes = new Map<string, Outcome>();
  private isOpen = false;
  private isComingIn = false;
  private gave = false;
  private readonly sent = new Set<Job>();
  /** Whoever waits for a call to end. */
  private readonly watching: (() => void)[] = [];
  private closest = Infinity;
  /** Set while the desk waits because PM said "too fast". */
  private pause: unknown = null;
  /** Counts how often what is known was thrown away: an answer asked for before that is not kept. */
  private age = 0;
  /** The last call that failed for good. */
  private failure: PmError | null = null;

  constructor(ask: (id: TileId) => Promise<TileAnswer>, clock: Clock) {
    this.ask = ask;
    this.clock = clock;
  }

  /** PM has said what there is to draw from. Before that the desk asks it for nothing. */
  open(): void {
    this.isOpen = true;
  }

  /** Whether an area is being downloaded, so that what isn't here now may be a moment later. */
  setComingIn(isComingIn: boolean): void {
    this.isComingIn = isComingIn;
  }

  /** Whether PM gave data for any square since what there is to draw from last changed. */
  get hasGiven(): boolean {
    return this.gave;
  }

  /** Whether PM held back any square, of those that are known. */
  get hasHeld(): boolean {
    return [...this.outcomes.values()].includes("held");
  }

  /** The square, from PM or from memory. Rejects only when `signal` takes the request back. */
  want(id: TileId, signal: AbortSignal): Promise<Square> {
    if (signal.aborted) return Promise.reject(dropped());
    if (!this.isOpen) return Promise.resolve({ kind: "miss", why: "unavailable" });
    if (id.z > this.closest) return Promise.resolve({ kind: "miss", why: "held" });
    const key = keyOf(id);
    const known = this.remembered(key);
    if (known) return Promise.resolve(known);
    return new Promise((resolve, reject) => {
      const job = this.jobs.get(key) ?? this.newJob(key, id);
      const take = (square: Square) => {
        signal.removeEventListener("abort", leave);
        resolve(square);
      };
      const leave = () => {
        job.wanted.delete(take);
        if (job.wanted.size === 0 && job.state !== "out") this.drop(job);
        reject(dropped());
      };
      signal.addEventListener("abort", leave, { once: true });
      job.wanted.add(take);
      this.pump();
    });
  }

  /** How a square turned out the last time it was asked for, if it was. */
  outcome(id: TileId): Outcome | undefined {
    return this.outcomes.get(keyOf(id));
  }

  /** Why the last square that failed did. */
  get lastFailure(): PmError | null {
    return this.failure;
  }

  /** What there is to draw from changed: nothing known so far counts, nor does an answer still on its
   *  way, so whoever wants that square next has it asked for anew. */
  forget(): void {
    this.age += 1;
    for (const [key, job] of [...this.jobs]) if (job.state === "out") this.jobs.delete(key);
    this.kept.clear();
    this.outcomes.clear();
    this.failure = null;
    this.gave = false;
  }

  /** Nothing closer than this is asked for from now on, whoever still wants it. */
  limit(zoom: number): void {
    this.closest = zoom;
    for (const job of [...this.jobs.values()]) {
      if (job.id.z <= zoom) continue;
      for (const take of [...job.wanted]) take({ kind: "miss", why: "held" });
      job.wanted.clear();
      // One that is out is done with when its answer comes, whatever that is.
      if (job.state !== "out") this.drop(job);
    }
  }

  /** Waits until nothing closer than this is on its way. */
  async noneCloser(zoom: number): Promise<void> {
    while ([...this.sent].some(({ id }) => id.z > zoom)) {
      await new Promise<void>((done) => this.watching.push(done));
    }
  }

  /** What failed is asked for anew: whether that is still so, only a new answer can say. */
  forgetFailures(): void {
    for (const [key, outcome] of [...this.outcomes]) {
      if (outcome === "failed") this.outcomes.delete(key);
    }
  }

  private remembered(key: string): Square | null {
    const data = this.kept.get(key);
    if (data) {
      // Used again, so the last to go.
      this.kept.delete(key);
      this.kept.set(key, data);
      return { kind: "data", data };
    }
    const outcome = this.outcomes.get(key);
    if (outcome === "empty") return { kind: "empty" };
    if (outcome !== "unavailable" && outcome !== "held") return null;
    return this.isComingIn ? null : { kind: "miss", why: outcome };
  }

  private newJob(key: string, id: TileId): Job {
    const job: Job = {
      id,
      wanted: new Set(),
      state: "queued",
      timer: null,
      tried: false,
      pauses: 0,
    };
    this.jobs.set(key, job);
    this.queue.push(job);
    return job;
  }

  /** Send what may go, first come first served. */
  private pump(): void {
    while (this.pause === null && this.sent.size < MOST_OUT) {
      const job = this.queue.shift();
      if (!job) return;
      void this.send(job);
    }
  }

  private async send(job: Job): Promise<void> {
    job.state = "out";
    this.sent.add(job);
    const age = this.age;
    let square: Square | null = null;
    let isTooFast = false;
    try {
      const answer = await this.ask(job.id);
      square =
        answer.status === "ok"
          ? { kind: "data", data: answer.data }
          : answer.status === "empty"
            ? { kind: "empty" }
            : { kind: "miss", why: answer.status };
    } catch (raw) {
      const error = raw instanceof PmError ? raw : new PmError(String(raw));
      isTooFast = error.code === CODE.tooFast && job.pauses < MOST_PAUSES;
      if (!isTooFast && (job.tried || isFinal(error))) {
        square = { kind: "miss", why: "failed" };
        if (age === this.age) this.failure = error;
      }
    }
    this.sent.delete(job);
    if (square) {
      if (age === this.age) this.keep(keyOf(job.id), square);
      this.finish(job, square);
    } else if (job.wanted.size === 0) {
      this.finish(job, { kind: "miss", why: "failed" });
    } else if (isTooFast) {
      this.waitWith(job);
    } else {
      this.rest(job);
    }
    this.pump();
    for (const done of this.watching.splice(0)) done();
  }

  /** Put the call back where it was, and send nothing for a moment. */
  private waitWith(job: Job): void {
    job.state = "queued";
    job.pauses += 1;
    this.queue.unshift(job);
    this.pause ??= this.clock.set(() => {
      this.pause = null;
      this.pump();
    }, PAUSE_MS);
  }

  /** Wait a little, then ask the second and last time. */
  private rest(job: Job): void {
    job.state = "resting";
    job.tried = true;
    job.timer = this.clock.set(() => {
      job.timer = null;
      job.state = "queued";
      this.queue.push(job);
      this.pump();
    }, RETRY_MS);
  }

  private keep(key: string, square: Square): void {
    this.outcomes.delete(key);
    this.outcomes.set(key, square.kind === "miss" ? square.why : square.kind);
    if (square.kind === "data") {
      this.kept.set(key, square.data);
      this.gave = true;
    }
    for (const [map, most] of [
      [this.outcomes, MOST_KNOWN],
      [this.kept, MOST_KEPT],
    ] as const) {
      const [oldest] = map.keys();
      if (map.size > most) map.delete(oldest);
    }
  }

  private finish(job: Job, square: Square): void {
    this.drop(job);
    for (const take of [...job.wanted]) take(square);
    job.wanted.clear();
  }

  private drop(job: Job): void {
    if (job.timer !== null) this.clock.clear(job.timer);
    job.timer = null;
    const at = this.queue.indexOf(job);
    if (at !== -1) this.queue.splice(at, 1);
    const key = keyOf(job.id);
    if (this.jobs.get(key) === job) this.jobs.delete(key);
  }
}
