// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  addBelowQuestion,
  alsoRenamedWords,
  listed,
  notPutBackWords,
  renameAlsoButton,
  stillOnWords,
  sublabelsMoveUpWords,
} from "./labelChangeWords";
import type { LabelChangePreview } from "./types";

const says = (over: Partial<LabelChangePreview> = {}): LabelChangePreview => ({
  name: "Friends",
  labels: 1,
  sublabels: 0,
  staying: 0,
  accounts: [],
  clash: null,
  ...over,
});
const lists = (provider: string, n: number, sending = true, account = "me@example.org") => ({
  provider,
  account,
  lists: n,
  sending,
});
const linked = (...accounts: [string, string?][]) =>
  accounts.map(([provider, email = "me@example.org"]) => ({ provider, email }));

describe("alsoRenamedWords", () => {
  const both = linked(["google"], ["icloud"]);

  it("is silent when only the label itself is renamed", () => {
    expect(alsoRenamedWords(says(), both)).toEqual([]);
    expect(alsoRenamedWords(says({ labels: 0 }), both)).toEqual([]);
    // Nothing is renamed at an account PM isn't sending to, so that alone is nothing to ask about.
    expect(alsoRenamedWords(says({ accounts: [lists("google", 1, false)] }), both)).toEqual([]);
  });

  it("counts the labels below and the lists, and names where they are", () => {
    expect(alsoRenamedWords(says({ labels: 4 }), both)).toEqual([
      "This also renames 3 labels below it.",
    ]);
    expect(alsoRenamedWords(says({ accounts: [lists("google", 1)] }), both)).toEqual([
      "This also renames 1 list in Google Contacts.",
    ]);
    const accounts = [lists("google", 2), lists("icloud", 2)];
    expect(alsoRenamedWords(says({ labels: 4, accounts }), both)).toEqual([
      "This also renames 3 labels below it, and 4 lists in Google Contacts and iCloud Contacts.",
    ]);
  });

  it("says an Outlook category keeps its name for good, since PM only reads it", () => {
    const accounts = [lists("microsoft", 2, false), lists("icloud", 1, false)];
    expect(alsoRenamedWords(says({ labels: 2, accounts }), null)).toEqual([
      "This also renames 1 label below it.",
      "1 list in iCloud Contacts keeps its old name until PM sends changes there.",
      "2 categories in Outlook Contacts keep their old names.",
    ]);
  });

  it("says what stays as it is while PM isn't sending", () => {
    const accounts = [lists("google", 2), lists("icloud", 2, false)];
    expect(alsoRenamedWords(says({ labels: 2, accounts }), both)).toEqual([
      "This also renames 1 label below it, and 2 lists in Google Contacts.",
      "2 lists in iCloud Contacts keep their old names until PM sends changes there.",
    ]);
  });

  it("never names an account that isn't linked, and says which of two it means", () => {
    const accounts = [lists("google", 1), lists("icloud", 1)];
    expect(alsoRenamedWords(says({ accounts }), linked(["google"]))).toEqual([
      "This also renames 1 list in Google Contacts.",
    ]);
    expect(alsoRenamedWords(says({ accounts }), [])).toEqual([]);
    const two = linked(["google"], ["google", "other@example.org"]);
    expect(alsoRenamedWords(says({ accounts: [lists("google", 1)] }), two)).toEqual([
      "This also renames 1 list in Google Contacts (me@example.org).",
    ]);
    // Before the accounts are read, every one the backend names is said.
    expect(alsoRenamedWords(says({ accounts }), null)).toHaveLength(1);
  });
});

describe("sublabelsMoveUpWords", () => {
  it("is silent for a label with none under it", () => {
    expect(sublabelsMoveUpWords(says({ labels: 0 }), null, [])).toEqual([]);
  });

  it("says where they go, which keep their whole names, and what that renames", () => {
    const p = says({ name: null, sublabels: 3, staying: 1, labels: 2 });
    expect(sublabelsMoveUpWords(p, "Friends", [])).toEqual([
      "The 3 labels under it move up to Friends.",
      "1 of them keeps its whole name, because the shorter one is taken.",
      "That renames 2 labels.",
    ]);
    // Two of the three move, and one of those has a label of its own: three renamed.
    const accounts = [lists("google", 3)];
    const deeper = sublabelsMoveUpWords({ ...p, labels: 3, accounts }, null, linked(["google"]));
    expect(deeper[2]).toBe(
      "That renames 3 labels in all, counting those further down, and 3 lists in Google Contacts.",
    );
    expect(sublabelsMoveUpWords({ ...p, staying: 2, labels: 1 }, null, [])[1]).toBe(
      "2 of them keep their whole names, because the shorter ones are taken.",
    );
    const one = says({ name: null, sublabels: 1, staying: 1, labels: 0 });
    expect(sublabelsMoveUpWords(one, null, [])).toEqual([
      "The label under it moves up to the top level.",
      "It keeps its whole name, because the shorter one is taken.",
    ]);
  });
});

it("asks about one more person or several", () => {
  expect(addBelowQuestion(1, "Friends")).toBe(
    "Add 1 more person from the labels below to Friends?",
  );
  expect(addBelowQuestion(4, "Friends")).toBe(
    "Add 4 more people from the labels below to Friends?",
  );
});

it("names the button for what is renamed", () => {
  const button = (over: Partial<LabelChangePreview>) =>
    renameAlsoButton(says(over), linked(["google"], ["icloud"]));
  expect(button({ accounts: [lists("google", 1)] })).toBe("Rename both");
  // A list PM isn't sending to keeps its name.
  expect(button({ accounts: [lists("google", 1), lists("icloud", 1, false)] })).toBe("Rename both");
  expect(button({ accounts: [lists("google", 1), lists("icloud", 1)] })).toBe("Rename anyway");
  expect(button({ labels: 2, accounts: [lists("google", 1)] })).toBe("Rename them all");
});

it("says who is still on which labels", () => {
  expect(stillOnWords(1, ["Work"])).toBe("The person added to Work is still on it.");
  expect(stillOnWords(2, ["A/B", "A"])).toBe(
    "The 2 people added to A/B are still on it, and on A.",
  );
});

it("says which label couldn't go back, where, and why", () => {
  expect(notPutBackWords("Book Club", "Allotment", "Allotment has been deleted")).toBe(
    "PM couldn't put Book Club back under Allotment, because Allotment has been deleted.",
  );
  expect(notPutBackWords("Tea", null, "there is already a label called Tea")).toBe(
    "PM couldn't put Tea back at the top level, because there is already a label called Tea.",
  );
});

it("lists names in words", () => {
  expect([listed([]), listed(["A"]), listed(["A", "B"]), listed(["A", "B", "C"])]).toEqual([
    "",
    "A",
    "A and B",
    "A, B and C",
  ]);
});
