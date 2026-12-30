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
import type { DictationBegun } from "../../lib/types";
import type { Late } from "../../kit/dictation/controller";
import { PageRefusal } from "./modBridge";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/** For how long a press counts as fresh, in every webview PM has. */
const FRESH_MS = 5000;

export class FrameVoice {
  /** The numbers this frame was given: it can end these, and have these tried again, and no others. */
  private readonly own = new Set<number>();
  /** The one begun last. */
  private last: { id: number; live: boolean; late: Late; ended: boolean } | null = null;
  /** When the user last did something in PM's own page. */
  private outside = -Infinity;
  private closed = false;

  constructor(
    private readonly session: string,
    private readonly frame: () => Element | null,
  ) {}

  async start(args: unknown): Promise<DictationBegun> {
    const { again = null } = (args ?? {}) as { again?: unknown };
    if (again !== null && !(isNumber(again) && this.own.has(again))) {
      throw new PageRefusal("badArgs", "PM has nothing more of that.");
    }
    if (navigator.userActivation?.isActive !== true || (again === null && this.pressedOutside())) {
      throw new PageRefusal("declined", "PM only listens right after you press something.");
    }
    const asked = performance.now();
    let begun: DictationBegun;
    let late: Late | null = null;
    try {
      begun = await startModDictation(this.session, again, (event) => late?.hear(event));
    } catch (e) {
      // PM's own sentence for the person: no model yet, no key, a meeting being recorded.
      throw new PageRefusal("declined", String(e));
    }
    this.own.add(begun.id);
    late = dictation.late(begun.id, begun.company);
    this.last = { id: begun.id, live: begun.live, late, ended: false };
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
    const { id, live } = this.last;
    // Without live words, all that was said is still to come.
    void (live ? dropDictation(id) : stopDictation(id)).catch(() => {});
  }

  /** The frame is gone, or about to go. */
  close(): void {
    this.closed = true;
    const { last } = this;
    if (!last) return;
    this.last = null;
    if (last.live) void dropDictation(last.id).catch(() => {});
    else {
      const begin = (toCome: boolean) => {
        if (toCome) last.late.begin();
      };
      void leaveDictation(last.id).then(begin, () => {});
    }
  }

  stop(args: unknown): null {
    const { id, drop, tidy } = (args ?? {}) as { id?: unknown; drop?: unknown; tidy?: unknown };
    if (!isNumber(id) || !this.own.has(id)) {
      throw new PageRefusal("badArgs", "PM isn't listening for this mod by that number.");
    }
    // It may have ended by itself in the meantime.
    const tell = drop === true ? dropDictation : tidy === true ? tidyDictation : stopDictation;
    void tell(id).catch(() => {});
    return null;
  }
}
