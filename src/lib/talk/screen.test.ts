// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { asks, canUndo, isBusy, pressedBy, readOut } from "./screen";

const box = (html: string): HTMLElement => {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
};
/** What `line` presses in `el`. */
const pressed = (el: HTMLElement, line: string) => {
  const found = pressedBy(el, line);
  return found && [found.button.textContent, found.how];
};

const CHANGE = `
  <section>
    <p data-aloud>Add the task <span>Buy bread</span><button>×</button></p>
    <button data-say="yes" data-ask="Shall I do that?">Yes</button>
    <button>Edit</button>
    <button data-say="no">No</button>
  </section>`;

describe("what is read out", () => {
  it("is the words on the screen, without the buttons, and then the question", () => {
    expect(readOut(box(CHANGE))).toEqual(["Add the task Buy bread", "Shall I do that?"]);
  });

  it("asks nothing twice", () => {
    const own = `<p data-aloud>Mark it done?</p><button data-say="yes" data-ask="Shall I?">Yes</button>`;
    expect(readOut(box(own))).toEqual(["Mark it done?"]);
  });

  it("reads each line by itself, and what a box holds", () => {
    const lines = `<ul data-aloud><li>Tea</li><li>Milk</li></ul><textarea data-aloud></textarea>`;
    const el = box(lines);
    el.querySelector("textarea")!.value = "cheap flights to Oslo";
    expect(readOut(el)).toEqual(["Tea", "Milk", "cheap flights to Oslo"]);
  });

  it("leaves out what is muted", () => {
    expect(readOut(box(`<div data-mute>${CHANGE}</div>`).children[0] as HTMLElement)).toEqual([]);
    expect(pressed(box(`<div data-mute>${CHANGE}</div>`), "yes")).toBeNull();
  });

  it("numbers what there is to choose from, and says how much more there is", () => {
    const many = Array.from({ length: 7 }, (_, n) => `<button data-say="pick">Task ${n}</button>`);
    const read = readOut(box(many.join("")));
    expect(read).toHaveLength(6);
    expect(read[1]).toBe("Number 2: Task 1.");
    expect(read[5]).toBe("And 2 more on the screen.");
  });

  it("keeps the arrow between what was and what comes", () => {
    const el = box(`<ul data-aloud><li>When: 05-01 → 06-01</li></ul>`);
    expect(readOut(el)).toEqual(["When: 05-01 → 06-01"]);
  });

  it("is what is asked, as long as something is", () => {
    expect(asks(box(CHANGE))).toBe("Add the task Buy bread\nShall I do that?");
    expect(asks(box(`<button data-say="pick">Task</button>`))).toBe("Number 1: Task.");
    expect(asks(box(`<p data-aloud>Added</p>`))).toBeNull();
  });

  it("names both answers where neither is a plain yes", () => {
    const either = `<button data-say="yes" data-either>Search the web</button><button data-say="no">Ask PM</button>`;
    expect(readOut(box(either))).toEqual(["Search the web or Ask PM?"]);
  });
});

describe("what a spoken answer presses", () => {
  it("is the button that is there", () => {
    expect(pressed(box(CHANGE), "Yes, please.")).toEqual(["Yes", "yes"]);
    expect(pressed(box(CHANGE), "No, leave it")).toEqual(["No", "no"]);
    expect(pressed(box(CHANGE), "Undo")).toBeNull();
    expect(pressed(box(CHANGE), "What is due today?")).toBeNull();
  });

  it("is never one that can't be pressed", () => {
    expect(pressed(box(`<button data-say="yes" disabled>Yes</button>`), "yes")).toBeNull();
  });

  it("is one of several by its number or its name", () => {
    const two = box(
      `<button data-say="pick">Call the bank</button><button data-say="pick">Pay the rent</button>`,
    );
    expect(pressed(two, "the second one")).toEqual(["Pay the rent", "pick"]);
    expect(pressed(two, "call the bank")).toEqual(["Call the bank", "pick"]);
    expect(pressed(two, "the third")).toBeNull();
  });

  it("never counts the way out as one of them", () => {
    const two = box(
      `<button data-say="pick">Call the bank</button><button data-say="pick">Pay the rent</button>
       <button data-say="no">None of these</button>`,
    );
    expect(pressed(two, "the last one")).toEqual(["Pay the rent", "pick"]);
    expect(pressed(two, "the third")).toBeNull();
    expect(pressed(two, "none of these")).toEqual(["None of these", "no"]);
    // A change has no first and no last.
    expect(pressed(box(CHANGE), "the first one")).toBeNull();
    expect(pressed(box(CHANGE), "the last one")).toBeNull();
  });
});

it("knows when PM is still busy, and when something can be undone", () => {
  expect(isBusy(box("<p></p>"))).toBe(false);
  expect(isBusy(box("<span data-busy></span>"))).toBe(true);
  expect(isBusy(box(`<button aria-busy="true">Yes</button>`))).toBe(true);
  const whole = box("<p></p>");
  whole.setAttribute("aria-busy", "true");
  expect(isBusy(whole)).toBe(true);
  expect(canUndo(box(`<button data-say="undo">Undo</button>`))).toBe(true);
  expect(canUndo(box(CHANGE))).toBe(false);
});
