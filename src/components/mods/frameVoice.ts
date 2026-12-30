// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Speaking into a text box in a mod's page (`voice.start` and `voice.stop`, #1268): PM's page's part of it.
// The backend has already said that this mod may; what only the page knows is whether the user is behind it.
// PM listens for a frame while the press or the key that asked for it is fresh, so no page of a mod can begin
// by itself. (A press inside a frame counts for the pages around it as well.) The words go from the backend
// to the frame, and nothing of them is seen here.

import { dropDictation, startModDictation, stopDictation } from "../../lib/ipc";
import type { DictationBegun } from "../../lib/types";
import { PageRefusal } from "./modBridge";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

export class FrameVoice {
  /** The numbers this frame was given: it can end these, and have these tried again, and no others. */
  private readonly own = new Set<number>();

  constructor(private readonly session: string) {}

  async start(args: unknown): Promise<DictationBegun> {
    const { again = null } = (args ?? {}) as { again?: unknown };
    if (again !== null && !(isNumber(again) && this.own.has(again))) {
      throw new PageRefusal("badArgs", "PM has nothing more of that.");
    }
    if (navigator.userActivation?.isActive !== true) {
      throw new PageRefusal("declined", "PM only listens right after you press something.");
    }
    let begun: DictationBegun;
    try {
      begun = await startModDictation(this.session, again);
    } catch (e) {
      // PM's own sentence for the person: no model yet, no key, a meeting being recorded.
      throw new PageRefusal("declined", String(e));
    }
    this.own.add(begun.id);
    return begun;
  }

  stop(args: unknown): null {
    const { id, drop } = (args ?? {}) as { id?: unknown; drop?: unknown };
    if (!isNumber(id) || !this.own.has(id)) {
      throw new PageRefusal("badArgs", "PM isn't listening for this mod by that number.");
    }
    // It may have ended by itself in the meantime.
    void (drop === true ? dropDictation(id) : stopDictation(id)).catch(() => {});
    return null;
  }
}
