// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The menus four of the document editor's buttons open: text styles, the two colours and the sides. Each
// choice is one the page and the Markdown view both know.

import { openContextMenu, type MenuItem } from "../../lib/contextMenu";
import type { FormatKey, FormatState } from "../../lib/docEditor/editing";
import { IS_MAC, MOD, SHIFT } from "../../lib/setupGuide";
import { HIGHLIGHT, HIGHLIGHTS, TEXT_COLOURS } from "../../lib/textColour";
import type { ToolbarMenu } from "./EditorToolbar";
import { say } from "../../kit/lib/words";

const ALT = IS_MAC ? "⌥" : "Alt+";

const STYLES: readonly (readonly [FormatKey, string, string])[] = [
  ["paragraph", say("Normal text"), "0"],
  ["h1", say("Heading 1"), "1"],
  ["h2", say("Heading 2"), "2"],
  ["h3", say("Heading 3"), "3"],
  ["h4", say("Heading 4"), "4"],
  ["h5", say("Heading 5"), "5"],
  ["h6", say("Heading 6"), "6"],
];
const SIDES: readonly (readonly [FormatKey, string, string])[] = [
  ["left", say("Left"), "L"],
  ["center", say("Centre"), "E"],
  ["right", say("Right"), "R"],
  ["justify", say("Justify"), "J"],
];

export interface MenuActions {
  format: (key: FormatKey) => void;
  /** As `setColour` takes it: `#rrggbb`, null for the usual highlighter, "none". */
  colour: (which: "colour" | "highlight", colour: string | null) => void;
}

function itemsOf(menu: ToolbarMenu, now: FormatState, act: MenuActions): MenuItem[] {
  switch (menu) {
    case "styles":
      return STYLES.map(([key, label, digit]) => ({
        label,
        hint: `${MOD}${ALT}${digit}`,
        checked: now.pressed[key],
        // A heading asked for again would come off, as its button takes it. Chosen, it stays.
        onSelect: () => !now.pressed[key] && act.format(key),
      }));
    case "side":
      return SIDES.map(([key, label, letter]) => ({
        label,
        hint: `${MOD}${SHIFT}${letter}`,
        checked: now.pressed[key],
        disabled: !now.enabled[key],
        onSelect: () => act.format(key),
      }));
    default: {
      const colours = menu === "colour" ? TEXT_COLOURS : HIGHLIGHTS;
      const chosen = now[menu];
      return [
        {
          label: menu === "colour" ? say("Automatic") : say("None"),
          checked: chosen === "none",
          onSelect: () => act.colour(menu, "none"),
        },
        {
          kind: "swatches",
          label: say("Colour"),
          options: colours.map(({ name, hex }) => ({
            name,
            color: hex ?? HIGHLIGHT,
            active: chosen === hex,
            onSelect: () => act.colour(menu, hex),
          })),
        },
      ];
    }
  }
}

const NAMES: Record<ToolbarMenu, string> = {
  styles: say("Text style"),
  colour: say("Text colour"),
  highlight: say("Highlight"),
  side: say("Align"),
};

export function openToolbarMenu(
  menu: ToolbarMenu,
  button: HTMLElement,
  now: FormatState,
  act: MenuActions,
): void {
  const { left, bottom } = button.getBoundingClientRect();
  const at = { clientX: left, clientY: bottom + 4, preventDefault: () => {} };
  openContextMenu(at, NAMES[menu], itemsOf(menu, now, act));
}
