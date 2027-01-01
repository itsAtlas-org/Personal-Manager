// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { SCROLLBAR_PX, spaceOf, type BoardSpace } from "./grid";

/** The cells a board's scroller (`.pm-pin-scroll`) has room for: its own box, less its padding as
 *  rendered and the room of the scrollbar down its right side.
 *
 *  That bar's room is ALWAYS there, whether or not it has a thumb (the class says `overflow-y: scroll`),
 *  and is the board's margin on that side. So the width never depends on whether the board scrolls. It
 *  used to: a board sized by what was left beside its scrollbars made them come and go, which changed
 *  its size, which made them come and go (the shaking, #1225), and the cure for that, room kept free for
 *  a bar on both axes, was a gap at the right and the bottom. A bar along the bottom comes only with a
 *  card wider than the window; it takes height alone, which the width doesn't depend on.
 *
 *  The box, not `clientWidth`, and the padding as rendered, not a constant, so neither a hidden bar nor
 *  Settings' Text size can make the two disagree (#1038). */
export function measureSpace(el: HTMLElement): BoardSpace {
  const box = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  return spaceOf(
    box.width - px(s.paddingLeft) - px(s.paddingRight) - SCROLLBAR_PX,
    box.height - px(s.paddingTop) - px(s.paddingBottom),
  );
}
