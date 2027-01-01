// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page as somebody uses it: making a set, putting things into it, going through them, and the same on Focus.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectPm } from "../lib/pm";
import { createStore, type RememberStore } from "../recall/store";
import { at, date, deck, gap, hidden, NOW, point, steps, storedAs } from "../recall/testing";
import type { Deck } from "../recall/types";
import { memoryPm, type Answers, type MemoryPm } from "../testing";
import { FocusQuiz } from "./FocusQuiz";
import { RememberView } from "./RememberView";

let pm: MemoryPm;
let store: RememberStore;
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => {
  cleanup();
  connectPm(null);
  vi.useRealTimers();
});

const MEETING = {
  uid: "m1@example.com",
  title: "Garden meeting",
  start: new Date(at(4, 10)).toISOString(),
  allDay: false,
  recurring: false,
};

async function start(decks: Deck[], line: string | null = null, answers: Answers = {}) {
  pm = await memoryPm({
    seed: storedAs(decks),
    answers: {
      "calendar.agenda": { events: [MEETING] },
      "focus.panel.set": { count: 0 },
      "ui.pickPeople": { opened: true },
      "ui.pickDocumentText": { opened: true },
      ...answers,
    },
  });
  let n = 0;
  store = createStore({ now: () => Date.now(), newId: () => `id${(n += 1)}` });
  render(
    line === null ? (
      <RememberView store={store} />
    ) : (
      <FocusQuiz store={store} line={line} now={Date.now} />
    ),
  );
  await act(async () => {
    await store.start();
    await pm.quiet();
  });
}
const press = (name: string | RegExp, box: HTMLElement = document.body) =>
  act(async () => {
    fireEvent.click(within(box).getByRole("button", { name }));
    await pm.quiet();
  });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const title = () => screen.getByRole("heading").textContent;
const BIOLOGY = () =>
  deck(
    "a",
    [point("p1", "Mitosis", "One cell becomes two"), point("p2", "Ribosome", "Makes proteins")],
    {
      title: "Biology test",
    },
  );

describe("the page", () => {
  it("keeps something the first time it is opened, without a set to make first", async () => {
    await start([]);
    // Looking at a form makes no set.
    await press("Something to know");
    await press("Cancel", screen.getByRole("dialog"));
    expect(store.get().decks).toEqual([]);
    await press("Something to know");
    await press("Add", screen.getByRole("dialog"));
    expect(screen.getByText("Write what to ask you.")).toBeTruthy();
    type("Question, word or point", "Capital of France");
    type("Answer", "Paris");
    await press("Add", screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(screen.getByRole("heading", { name: "1 thing to look at" })).toBeTruthy();
    expect(store.get().decks).toMatchObject([
      { title: "In general", when: null, items: [{ front: "Capital of France", back: "Paris" }] },
    ]);
  });

  it("prepares for a meeting of the calendar: its guests come first, and its day is kept", async () => {
    await start([]);
    await press("Prepare for Garden meeting");
    await press("People");
    expect(pm.of("ui.pickPeople")[0].args).toEqual({
      event: { uid: MEETING.uid, start: MEETING.start },
    });
    await press("Back to all sets");
    expect(screen.queryByRole("button", { name: "Prepare for Garden meeting" })).toBe(null);
    expect(screen.getByRole("heading", { name: "Coming up" })).toBeTruthy();
  });

  it("goes through what is due, and asks again in the same sitting what wasn't there yet", async () => {
    await start([BIOLOGY()]);
    await press("Go through them");
    expect(title()).toBe("Mitosis");
    expect(screen.queryByText("One cell becomes two")).toBe(null);
    await press("Click to show the answer");
    expect(screen.getByText("One cell becomes two")).toBeTruthy();
    await press(/^Not yet/);
    expect(title()).toBe("Ribosome");
    await press("Click to show the answer");
    await press(/^Knew it/);
    expect(title()).toBe("Mitosis");
    await press("Click to show the answer");
    await press(/^Almost/);
    expect(title()).toBe("Done. You looked at 2 things.");
    const steps = store.get().decks[0].items.map((item) => item.asks.back?.step);
    expect(steps).toEqual([1, 1]);
    await press("Back");
    expect(screen.getByRole("heading", { name: "Nothing to look at now" })).toBeTruthy();
  });

  it("works with the keyboard alone", async () => {
    await start([BIOLOGY()]);
    await press("Go through them");
    const key = (key: string) =>
      act(async () => {
        fireEvent.keyDown(document.activeElement ?? document.body, { key });
        await pm.quiet();
      });
    await key("3");
    expect(title()).toBe("Mitosis");
    await key(" ");
    expect(screen.getByText("One cell becomes two")).toBeTruthy();
    await key("3");
    expect(title()).toBe("Ribosome");
  });

  const WORDS = () =>
    deck("a", [
      point("p1", "Mitosis", "One cell becomes two"),
      point("p2", "Ribosome", "Makes proteins"),
      point("p3", "Membrane", "Holds the cell together"),
    ]);
  const PROTEINS = /Makes proteins/;

  it("gives answers to choose from when asked to, and goes on doing so", async () => {
    await start([WORDS()]);
    await press("Go through them");
    await press("Give me choices");
    expect(pm.storage.get("settings")?.value).toEqual({ v: 1, choices: true });
    expect(screen.queryByRole("button", { name: "Click to show the answer" })).toBe(null);
    // A wrong one counts at once, shows the right one, and the question comes round again.
    await press(PROTEINS);
    expect(screen.getByText("Not this one")).toBeTruthy();
    expect(screen.getByRole("button", { name: /One cell becomes two.*Right/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Knew it/ })).toBe(null);
    expect(store.get().decks[0].items[0].asks.back?.trace).not.toBe(null);
    await press("Next");
    expect(title()).toBe("Ribosome");
    // The right one may have been luck, and only the person knows.
    await press(PROTEINS);
    await press(/^I guessed/);
    expect(store.get().decks[0].items[1].asks.back?.step).toBe(1);
    expect(title()).toBe("Membrane");
    await press("Without choices");
    await press("Click to show the answer");
    await press(/^Knew it/);
    expect(title()).toBe("Mitosis");
    expect(screen.getByRole("button", { name: "Click to show the answer" })).toBeTruthy();
  });

  it("is chosen from with the keyboard too", async () => {
    await start([WORDS()]);
    await press("Go through them");
    await press("Give me choices");
    const key = (key: string) =>
      act(async () => {
        fireEvent.keyDown(document.activeElement ?? document.body, { key });
        await pm.quiet();
      });
    const number = screen
      .getAllByRole("listitem")
      .findIndex((one) => /One cell/.test(one.textContent ?? ""));
    await key(String(number + 1));
    expect(screen.getByText("Right")).toBeTruthy();
    await key(" ");
    expect(title()).toBe("Ribosome");
  });

  it("says when each answer brings it back, and takes the last one back", async () => {
    await start([BIOLOGY()]);
    await press("Go through them");
    await press("Click to show the answer");
    expect(screen.getByRole("button", { name: /^Not yet: in a moment$/ })).toBeTruthy();
    const before = store.get().decks;
    await press(/^Knew it: today at/);
    await press("Undo");
    expect(title()).toBe("Mitosis");
    expect(store.get().decks).toEqual(before);
    await press("Click to show the answer");
    await press(/^Knew it/);
    await press("Later");
    expect(title()).toBe("Done. You looked at 1 thing.");
    // The last one can be taken back from there too: here that it was put off.
    await press("Take back the last answer");
    expect(title()).toBe("Ribosome");
    expect(store.get().decks[0].items[1].asks.back?.moved).toBe(null);
  });

  it("goes back to a question that was chosen wrongly, as it was before", async () => {
    await start([WORDS()]);
    await press("Go through them");
    await press("Give me choices");
    await press(PROTEINS);
    await press("Next");
    await press("Undo");
    expect(title()).toBe("Mitosis");
    expect(store.get().decks[0].items[0].asks.back?.trace).toBe(null);
  });

  it("opens a list step by step, and the last step is the whole answer", async () => {
    await start([deck("a", [steps("s", "Mitosis, in order", ["Prophase", "Metaphase"])])]);
    await press("Go through them");
    await press("Click to show step 1 of 2");
    expect(screen.getByText("1. Prophase")).toBeTruthy();
    expect(screen.queryByText("2. Metaphase")).toBe(null);
    await press("Click to show step 2 of 2");
    expect(screen.getByText("2. Metaphase")).toBeTruthy();
    await press(/^Knew it/);
  });

  it("offers no choices where there aren't enough other answers", async () => {
    await start([BIOLOGY()]);
    await press("Go through them");
    expect(screen.queryByRole("button", { name: "Give me choices" })).toBe(null);
  });

  it("runs through a talk in order, and counts nothing", async () => {
    await start([BIOLOGY()]);
    await press("Open Biology test");
    await press("Run through it aloud");
    expect(title()).toBe("Mitosis");
    await press("Show what I wrote");
    expect(screen.getByText("One cell becomes two")).toBeTruthy();
    await press("Next point");
    await press("Finish");
    expect(screen.getByText(/That was all of it/)).toBeTruthy();
    expect(pm.methods()).not.toContain("storage.set");
  });

  it("offers the points of a document, and adds the ticked ones to the set that asked", async () => {
    await start([BIOLOGY()]);
    await press("Open Biology test");
    await press("From a document");
    const text =
      "# Chapter 2\n\n## Cell\n\nthe smallest unit of life\n\n## DNA\n\n- Long\n- Carries the genes";
    await act(async () => {
      store.heard("document.text", { key: "k", title: "Chapter 2", text, cut: true });
    });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/only its beginning is here/)).toBeTruthy();
    expect(within(dialog).queryByRole("checkbox", { name: "Chapter 2" })).toBe(null);
    expect(within(dialog).getByText("Long · Carries the genes")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /DNA/ }));
    await press("Add 1", dialog);
    expect(store.get().decks[0].items.slice(2)).toMatchObject([
      { front: "Cell", back: "the smallest unit of life" },
    ]);
    expect(pm.methods()).not.toContain("ai.complete");
  });

  it("lets an AI write questions when asked, on this computer, and says who wrote them", async () => {
    const answer =
      '{"questions":[{"question":"What is a cell?","answer":"The smallest unit of life"}]}';
    await start([BIOLOGY()], null, { "ai.complete": { text: answer } });
    await press("From notes");
    type("Paste or write your notes", "A cell is the smallest unit of life.");
    await press("Let an AI write questions");
    expect(pm.of("ai.complete")[0].args).toMatchObject({ only: "this-computer" });
    expect(screen.getByText(/An AI wrote these/)).toBeTruthy();
    await press("Add 1", screen.getByRole("dialog"));
    expect(store.get().decks[0].items[2]).toMatchObject({ front: "What is a cell?" });
  });

  it("deletes a set only after a yes", async () => {
    await start([BIOLOGY()]);
    await press("Open Biology test");
    await press("Delete");
    await press("Delete", screen.getByRole("dialog"));
    expect(store.get().decks).toEqual([]);
    expect(screen.getByRole("heading", { name: "What do you want to remember?" })).toBeTruthy();
  });

  it("stops asking one thing, and asks it again", async () => {
    await start([BIOLOGY()]);
    await press("Open Biology test");
    await press("Change Mitosis");
    await press("Stop asking");
    expect(screen.getByText("Not asked")).toBeTruthy();
    await press("Change Mitosis");
    await press("Ask me again");
    expect(screen.queryByText("Not asked")).toBe(null);
  });
});

describe("the pages where things are made", () => {
  const go = (page: string) => press(page, screen.getByRole("navigation"));

  it("makes one flashcard after the other, and shows each as it will be asked", async () => {
    await start([BIOLOGY()]);
    await go("Flashcards");
    await press("Save and write the next");
    expect(screen.getByText("Write what to ask you.")).toBeTruthy();
    type("Question, word or point", "a casa");
    type("Answer", "the house");
    fireEvent.click(screen.getByRole("checkbox", { name: /Ask it the other way round too/ }));
    expect(screen.getByRole("heading", { name: "a casa" })).toBeTruthy();
    await press("Turn the card over");
    expect(screen.getByText("the house", { selector: "dd" })).toBeTruthy();
    await press("Save and write the next");
    expect(screen.getByText("1 card added")).toBeTruthy();
    expect((screen.getByLabelText("Answer") as HTMLTextAreaElement).value).toBe("");
    expect(store.get().decks[0].items[2]).toMatchObject({ front: "a casa", both: true });
    expect(Object.keys(store.get().decks[0].items[2].asks)).toEqual(["back", "front"]);
    expect(screen.getByRole("heading", { name: "3 cards in this set" })).toBeTruthy();
  });

  it("hides the words that are selected in a sentence", async () => {
    await start([BIOLOGY()]);
    await go("Flashcards");
    await press("Fill the gap");
    type("Sentence", "Plants give off oxygen.");
    await press("Hide the selected words");
    expect(screen.getByText("Select the words to hide in the sentence first.")).toBeTruthy();
    const box = screen.getByLabelText("Sentence") as HTMLTextAreaElement;
    box.setSelectionRange(16, 22);
    await press("Hide the selected words");
    expect(box.value).toBe("Plants give off [[oxygen]].");
    expect(screen.getByRole("heading", { name: "Plants give off ____." })).toBeTruthy();
    await press("Save and write the next");
    expect(store.get().decks[0].items[2]).toMatchObject({ kind: "gap" });
  });

  it("writes a list a line for each step, whatever stands before it", async () => {
    await start([]);
    await go("Flashcards");
    await press("A list in order");
    type("What is it a list of?", "Mitosis");
    type("The steps, one on each line", "1. Prophase\n2) Metaphase\n\n- Anaphase");
    await press("Save and write the next");
    expect(store.get().decks[0].items[0]).toMatchObject({
      steps: ["Prophase", "Metaphase", "Anaphase"],
    });
  });

  it("changes a card without losing what was learnt of it", async () => {
    await start([deck("a", [gap("g", "[[Lima]] is in [[Peru]].")])]);
    await act(async () => store.answer("g", "gap-2", "knew"));
    await go("Flashcards");
    await press("Change ____ is in ____.");
    const box = screen.getByRole("dialog");
    fireEvent.change(within(box).getByLabelText("Sentence"), {
      target: { value: "The capital of [[Peru]] is [[Lima]]." },
    });
    await press("Save", box);
    const [item] = store.get().decks[0].items;
    expect([item.asks["gap-1"]?.step, item.asks["gap-2"]?.step]).toEqual([1, 0]);
  });

  it("finds a card among many, and draws them fifty at a time", async () => {
    const many = Array.from({ length: 120 }, (_, n) => point(`p${n}`, `Word ${n}`, `Mean ${n}`));
    await start([deck("a", many)]);
    await go("Flashcards");
    const rows = () => screen.getAllByRole("button", { name: /^Change Word/ }).length;
    expect(rows()).toBe(50);
    await press("Show more, 70 are left");
    expect(rows()).toBe(100);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "mean 11" } });
    expect(rows()).toBe(11);
  });

  it("puts points at places, and walks from one to the next", async () => {
    await start([deck("a", [point("p1", "Repairs take three weeks")], { title: "Talk" })]);
    await go("Memory walk");
    await press("Put 1 point on the way");
    expect(store.get().decks[0].items[0]).toMatchObject({ place: "Front door" });
    // The next free place is there already.
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("Hall");
    type("What do you want to remember there?", "Half are small things");
    type("The picture in your head", "A bucket of tiny screws");
    await press("Add the stop");
    expect((screen.getByLabelText("Place") as HTMLInputElement).value).toBe("Kitchen");
    await press("Walk it now");
    expect(title()).toBe("Front door");
    await press("Walk on");
    expect(title()).toBe("Hall");
    expect(screen.queryByText("Half are small things")).toBe(null);
    await press("Show what stands here");
    expect(screen.getByText("Half are small things")).toBeTruthy();
    expect(screen.getByText("A bucket of tiny screws")).toBeTruthy();
  });

  it("changes what is under the parts of a picture", async () => {
    await start([deck("a", [hidden("h", ["Stem", "Leaf"], { title: "A plant" })])]);
    await press("Open Set a");
    await press("Change A plant");
    fireEvent.change(screen.getByLabelText("What is under part 2"), { target: { value: "Root" } });
    await press("Take part 1 away");
    await press("Save, with 1 question");
    // Back where it began, with the number the part has always had.
    expect(screen.getByRole("heading", { name: "Set a" })).toBeTruthy();
    const [item] = store.get().decks[0].items;
    expect(item).toMatchObject({ boxes: [{ n: 2, label: "Root" }] });
    expect(Object.keys(item.asks)).toEqual(["box-2"]);
  });

  it("brings in a table of words, and only what isn't here yet", async () => {
    await start([deck("a", [point("p1", "dog", "o cão")], { title: "Words" })]);
    await press("From Anki");
    const text = "dog\to cão\ncat\to gato\nhello\tolá";
    const file = Object.assign(new File([text], "Words.txt"), { text: async () => text });
    Object.assign(file, { slice: () => ({ text: async () => text.slice(0, 2) }) });
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Choose a file"), { target: { files: [file] } });
      await pm.quiet();
    });
    expect(screen.getByText("3 cards · 1 is here already")).toBeTruthy();
    await press("Bring in 2 cards");
    expect(screen.getByText("2 cards are here.")).toBeTruthy();
    expect(store.get().decks).toMatchObject([
      { items: [{}, { front: "cat" }, { front: "hello" }] },
    ]);
  });
});

const TRACE = { stability: 2, difficulty: 8, last: NOW, first: NOW };

describe("the first page", () => {
  it("shows how each set stands, and what slips away", async () => {
    const often = point("p1", "Ribosome", "Makes proteins");
    const ask = { ...often.asks.back, step: 0, due: NOW, moved: null, missed: 9, trace: TRACE };
    await start([
      deck("a", [{ ...often, asks: { back: ask } } as typeof often, point("p2", "b", "c")]),
    ]);
    expect(screen.getByText("0 sit well · 1 on the way · 1 new")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "These keep slipping away" })).toBeTruthy();
    expect(screen.getByText(/Forgotten 9 times/)).toBeTruthy();
    expect(screen.getByText("Today: 2 questions")).toBeTruthy();
  });

  it("takes two minutes when there is more", async () => {
    const many = Array.from({ length: 15 }, (_, n) => point(`p${n}`, `Q${n}`, `A${n}`));
    await start([deck("a", many)]);
    expect(screen.getByText("About 5 minutes.")).toBeTruthy();
    await press("Only two minutes");
    expect(screen.getByText("6 left")).toBeTruthy();
  });

  it("opens the next page at its top", async () => {
    await start([BIOLOGY()]);
    const page = screen.getByRole("main");
    page.scrollTop = 400;
    await press("Flashcards");
    expect(page.scrollTop).toBe(0);
  });
});

describe("on Focus", () => {
  it("begins with the question that was pressed, and is short", async () => {
    const many = Array.from({ length: 9 }, (_, n) => point(`p${n}`, `Q${n}`, `A${n}`));
    await start([deck("a", many)], "p3:back");
    expect(title()).toBe("Q3");
    expect(screen.getByText("5 left")).toBeTruthy();
    for (let n = 0; n < 4; n += 1) {
      await press("Click to show the answer");
      await press(/^Knew it/);
    }
    await press("Later");
    expect(screen.getByText("Done. You looked at 4 things.")).toBeTruthy();
    await press("4 more");
    expect(title()).toBe("Q5");
  });

  it("goes through a whole set for its last look", async () => {
    await start([BIOLOGY()], "set:a");
    expect(title()).toBe("Mitosis");
    expect(screen.getByText("2 left")).toBeTruthy();
  });

  it("shows a day, and puts it away until the day itself", async () => {
    await start([deck("a", [date("d1", "Spring fair", "2027-03-05", { yearly: true })])], "day:d1");
    expect(screen.getByText("Spring fair")).toBeTruthy();
    expect(screen.getByText(/in 3 days/)).toBeTruthy();
    await press("Got it");
    expect(screen.getByText(/You see it again on the day/)).toBeTruthy();
  });

  it("is done with a day that was put away on the day, until its next time if it has one", async () => {
    const today = "2027-03-02";
    const fair = date("d1", "Spring fair", today, { yearly: true });
    await start([deck("a", [fair, date("d2", "Hand in the form", today)])], "day:d1");
    await press("Got it");
    expect(screen.getByText(/It comes back before the next one/)).toBeTruthy();
    cleanup();
    render(<FocusQuiz store={store} line="day:d2" now={Date.now} />);
    await press("Got it");
    expect(screen.getByText("Done.")).toBeTruthy();
  });

  it("says so when what was pressed is gone", async () => {
    await start([], "p1:back");
    expect(screen.getByText("Nothing to look at here now.")).toBeTruthy();
  });
});
