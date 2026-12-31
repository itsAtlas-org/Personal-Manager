// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The menu of a label in the People sidebar, the same one from its ⋯ button and from a right-click. One
// pure builder, like the person menu's. It is the keyboard's way to everything dragging a label does.
// Every item that ends in an ellipsis is followed by a dialog, which says what else changes before
// anything does.

import type { MenuItem } from "../kit/lib/contextMenu";
import { say } from "../kit/lib/words";

export interface LabelMenuHandlers {
  newSublabel: () => void;
  rename: () => void;
  putUnder: () => void;
  /** Whether people added to a label under this one are added to this one too. */
  setInherit: (on: boolean) => void;
  /** Ask "Delete the label?"; the dialog does the delete. */
  askDelete: () => void;
}

export interface LabelMenuState {
  inherit: boolean;
  /** There is another label to put it under, or a top level to take it out to. */
  canMove: boolean;
}

export const INHERIT_WORDS = say("People added to a label under this one are added here too");

export function labelMenuItems(s: LabelMenuState, h: LabelMenuHandlers): MenuItem[] {
  return [
    { label: say("New sublabel…"), onSelect: h.newSublabel },
    { label: say("Rename…"), onSelect: h.rename },
    { label: say("Put under…"), disabled: !s.canMove, onSelect: h.putUnder },
    { kind: "separator" },
    { label: INHERIT_WORDS, checked: s.inherit, onSelect: () => h.setInherit(!s.inherit) },
    { kind: "separator" },
    { label: say("Delete…"), danger: true, onSelect: h.askDelete },
  ];
}
