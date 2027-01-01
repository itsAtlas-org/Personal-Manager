// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Focus box shows and asks, for somebody who listens. PM reads out the very words that are on the
// screen and a spoken answer presses the very button that is there, so a talk can do nothing that a hand
// couldn't, and nobody is asked one thing and shown another. What counts says so itself:
//
//   data-aloud          its words are read out. In a box to type in, what is in it.
//   data-say="yes"      the button that a yes presses. Also "no", "undo", and "pick" for one of several.
//   data-ask="…"        on the "yes" button: the question, where the words before it ask none.
//   data-either         on the "yes" button: both answers are named, because neither is a plain yes or no.
//   data-mute           nothing of this inside it counts.

import { say, sayCount, sayEither } from "../../kit/lib/words";
import { meant, picked, type Meant } from "./meant";
import { sentencesOf } from "./sentences";

/** So many things to pick from are read out. */
const READ_MOST = 5;

const BLOCK = new Set(["P", "LI", "UL", "OL", "DIV", "SECTION"]);

/** The words in `el`, a line for each thing that stands on its own. */
function linesIn(el: Element): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return `${el.value}\n`;
  let out = "";
  for (const node of el.childNodes) {
    if (node instanceof Text) out += node.data;
    else if (node instanceof Element) {
      if (node.matches("button, [aria-hidden=true]")) continue;
      // Styled as a line of its own.
      const alone = BLOCK.has(node.tagName) || node.classList.contains("block");
      out += alone ? `\n${linesIn(node)}\n` : linesIn(node);
    }
  }
  return out;
}

const textOf = (el: Element): string => (el.textContent ?? "").replace(/\s+/g, " ").trim();

const buttons = (box: Element, what: string): HTMLButtonElement[] =>
  [...box.querySelectorAll<HTMLButtonElement>(`button[data-say="${what}"]`)].filter(
    (b) => !b.disabled && !b.closest("[data-mute]"),
  );

const first = (box: Element, what: string): HTMLButtonElement | null => {
  const all = buttons(box, what);
  return all.length > 0 ? all[0] : null;
};

const BUSY = '[aria-busy="true"], [data-busy]';

/** PM is still doing what it was told, or a part of what it will show isn't there yet. */
export const isBusy = (box: Element): boolean =>
  box.matches(BUSY) || box.querySelector(BUSY) !== null;

/** Whether something was done that can be taken back here. */
export const canUndo = (box: Element): boolean => buttons(box, "undo").length > 0;

/** What is there to be read out now, a sentence each. */
export function readOut(box: Element): string[] {
  const out = [...box.querySelectorAll("[data-aloud]")]
    .filter((el) => !el.closest("[data-mute]"))
    // What becomes something else has an arrow between the two, which Rust says as "to".
    .flatMap((el) => sentencesOf(linesIn(el), true));
  const options = buttons(box, "pick").map(textOf);
  options.slice(0, READ_MOST).forEach((option, at) => {
    out.push(say("Number {n}: {option}.", { n: at + 1, option }));
  });
  if (options.length > READ_MOST) {
    out.push(
      sayCount(
        options.length - READ_MOST,
        "And one more on the screen.",
        "And {n} more on the screen.",
      ),
    );
  }
  const yes = first(box, "yes");
  if (yes?.hasAttribute("data-either")) {
    out.push(`${sayEither([yes, ...buttons(box, "no")].map(textOf))}?`);
  } else if (yes?.dataset.ask && !/[?？]$/.test(out.slice(-1).join(""))) out.push(yes.dataset.ask);
  return out;
}

/** What waits for a yes or a choice here, in the words that are read out for it. Null when nothing does. */
export const asks = (box: Element): string | null =>
  first(box, "yes") || first(box, "pick") ? readOut(box).join("\n") : null;

/** The button that `line` means, and what was meant with it. Null when it is no answer to what is there. */
export function pressedBy(
  box: Element,
  line: string,
): { button: HTMLButtonElement; how: Meant | "pick" } | null {
  const how = meant(line);
  if (how === "yes" || how === "no" || how === "undo") {
    const button = first(box, how);
    return button ? { button, how } : null;
  }
  if (how) return null;
  const several = buttons(box, "pick");
  const all = [...several, ...buttons(box, "yes"), ...buttons(box, "no")];
  const at = picked(line, all.map(textOf), several.length);
  if (at === null) return null;
  const said = all[at].dataset.say;
  return { button: all[at], how: said === "yes" || said === "no" ? said : "pick" };
}
