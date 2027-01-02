// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Speaking into a text box in a mod's page (`voice.start` and `voice.stop`, #1268): PM's page's part of it.
// The backend has already said that this mod may; what only the page knows is whether the user is behind it.
// PM listens for a frame while the press or the key that asked for it is fresh, so no page of a mod can begin
// by itself. A press inside a frame counts for the pages around it as well, and one in PM's own page counts
// there too, so that one is told apart. The words go from the backend to the frame, and nothing of them is
// seen here.
//
// The frame hears its own presses and keys, and none of those in PM around it. Those end it from here. And when
// the frame goes while a company is still writing down what was said, the words come to PM's own page.

import { dictation } from "../../lib/dictation/controller";
import {
  dropDictation,
  leaveDictation,
  startModDictation,
  stopDictation,
  tidyDictation,
} from "../../lib/ipc";
import type { DictationBegun, DictationEvent } from "../../lib/types";
import type { Late } from "../../kit/dictation/controller";
import { PageRefusal } from "./modBridge";
import { say } from "../../kit/lib/words";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/** For how long a press counts as fresh, in every webview PM has. */
const FRESH_MS = 5000;

interface Last {
  id: number;
  /** All that was said is in the box by now. */
  live: boolean;
  late: Late;
  ended: boolean;
  /** All words are in the box, and a model is asked for a clean text of them. */
  tidying?: boolean;
  /** Whether its last words come to PM's own page, once that was asked. */
  handed?: Promise<boolean>;
}

export class FrameVoice {
  /** The numbers this frame was given: it can end these, and have these tried again, and no others. */
  private readonly own = new Set<number>();
  /** The one begun last. */
  private last: Last | null = null;
  /** When the user last did something in PM's own page. Opening the frame's tab was that. */
  private outside = performance.now();
  private closed = false;

  constructor(
    private readonly session: string,
    private readonly frame: () => Element | null,
  ) {}

  async start(args: unknown): Promise<DictationBegun> {
    const { again = null, others } = (args ?? {}) as { again?: unknown; others?: unknown };
    if (again !== null && !(isNumber(again) && this.own.has(again))) {
      throw new PageRefusal("badArgs", say("PM has nothing more of that."));
    }
    if (navigator.userActivation?.isActive !== true || (again === null && this.pressedOutside())) {
      throw new PageRefusal("declined", say("PM only listens right after you press something."));
    }
    const asked = performance.now();
    let begun: DictationBegun;
    let late: Late | null = null;
    try {
      const on = (event: DictationEvent) => late?.hear(event);
      begun = await startModDictation(this.session, again, others === true, on);
    } catch (e) {
      // PM's own sentence for the person: no model yet, no key, a meeting being recorded.
      throw new PageRefusal("declined", String(e));
    }
    this.own.add(begun.id);
    late = dictation.late(begun.id, begun.company);
    this.last = { id: begun.id, live: begun.live && !begun.checked, late, ended: false };
    // What came while PM was opening the microphone.
    if (this.closed) this.close();
    else if (this.outside > asked) this.end();
    return begun;
  }

  /** The press that is still fresh may be one in PM's own page: it was a moment ago, and the frame hasn't got
   *  the keyboard. */
  private pressedOutside(): boolean {
    const frame = this.frame();
    const inFront = document.hasFocus() && frame !== null && document.activeElement === frame;
    return !inFront && performance.now() - this.outside < FRESH_MS;
  }

  /** The user pressed or typed something in PM, outside the frame: as leaving the box is in PM's own page. */
  leftFrame(): void {
    this.outside = performance.now();
    this.end();
  }

  private end(): void {
    if (!this.last || this.last.ended) return;
    this.last.ended = true;
    const { id, live, tidying } = this.last;
    // Without live words, all that was said is still to come.
    void (live || tidying ? dropDictation(id) : stopDictation(id)).catch(() => {});
  }

  /** The frame is about to go, and nobody sees what still comes into it. It may come back into view all the
   *  same: for it this one is over then, which the backend tells it. */
  goes(): void {
    if (this.last?.live) this.end();
    else if (this.last) void this.handOver(this.last);
  }

  /** The frame is gone. */
  close(): void {
    this.closed = true;
    const { last } = this;
    if (!last) return;
    this.last = null;
    const drop = () => void dropDictation(last.id).catch(() => {});
    if (last.live) drop();
    // Sound that waited in the frame to be tried again goes with it.
    else void this.handOver(last).then((toCome) => toCome || drop());
  }

  private handOver(last: Last): Promise<boolean> {
    last.handed ??= leaveDictation(last.id).then(
      (toCome) => {
        if (toCome) last.late.begin();
        return toCome;
      },
      () => false,
    );
    return last.handed;
  }

  stop(args: unknown): null {
    const { id, drop, tidy } = (args ?? {}) as { id?: unknown; drop?: unknown; tidy?: unknown };
    if (!isNumber(id) || !this.own.has(id)) {
      throw new PageRefusal("badArgs", say("PM isn't listening for this mod by that number."));
    }
    // It may have ended by itself in the meantime.
    if (tidy === true && this.last?.id === id) this.last.tidying = true;
    const tell = drop === true ? dropDictation : tidy === true ? tidyDictation : stopDictation;
    void tell(id).catch(() => {});
    return null;
  }
}
