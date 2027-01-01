// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings has a page Look, whose seven previews each set one word in their own look's headline font. A font
// that arrives makes WebKit draw the whole window again, so the first opening drew it all several times
// over. These few faces are therefore read ahead, in a quiet moment, where the redraw holds nothing up.

import { FONTS, SYSTEMS, type System } from "../../theme";
import { say } from "../../kit/lib/words";

/** How long PM has been left alone before it reads them. */
const QUIET_MS = 2000;

/** The weight a preview's title is set in: `.lp-title` in setup.css. */
const titleWeight = (system: System) => (system === "front" ? 500 : 700);

/** Reads the previews' fonts once nobody has touched PM for a moment. Returns what calls it off. */
export function readPreviewFontsWhenQuiet(win: Window = window): () => void {
  const events = ["pointermove", "pointerdown", "wheel", "keydown"];
  let timer = 0;
  const wait = () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      stop();
      for (const system of SYSTEMS) {
        // A face that can't be read is only the preview's loss: it shows the next font in line.
        win.document.fonts
          ?.load(
            say("{system} 1em {head}", { system: titleWeight(system), head: FONTS[system].head }),
            say("Today"),
          )
          .catch(() => {});
      }
    }, QUIET_MS);
  };
  const stop = () => {
    win.clearTimeout(timer);
    for (const e of events) win.removeEventListener(e, wait);
  };
  for (const e of events) win.addEventListener(e, wait, { passive: true });
  wait();
  return stop;
}
