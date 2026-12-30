// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  mentionAt,
  putName,
  remindChoices,
  remindLabel,
  reminderParts,
  titleParts,
  untilText,
} from "./eventPeople";
import type { EventPerson } from "./types";

const who = (id: number, name: string): EventPerson => ({
  id,
  uid: `uid-${id}`,
  name,
  given: name.split(" ")[0],
  only_this: false,
});
const SAM = who(1, "Sam Okafor");
const NOOR = who(2, "Noor Haddad");

/** The parts as text, a person's in brackets. */
const said = (parts: ReturnType<typeof titleParts>) =>
  parts.map((p) => (p.person ? `[${p.text}]` : p.text)).join("");

describe("mentionAt", () => {
  const at = (text: string) => mentionAt(text, text.length);

  it("finds what follows an @ at the start of a word", () => {
    expect(at("@")).toEqual({ at: 0, query: "" });
    expect(at("Concert with @sa")).toEqual({ at: 13, query: "sa" });
    expect(at("Concert with @sam ok")).toEqual({ at: 13, query: "sam ok" });
    expect(mentionAt("Dinner @no tomorrow", 10)).toEqual({ at: 7, query: "no" });
  });

  it("leaves an address, a place and a line without one alone", () => {
    expect(at("mail sam@example")).toBeNull();
    expect(at("Lunch @ Rosa's")).toBeNull();
    expect(at("Lunch")).toBeNull();
  });
});

describe("putName", () => {
  it("puts the plain name where the @ was", () => {
    const text = "Concert with @sa";
    const mention = mentionAt(text, text.length)!;
    expect(putName(text, mention, text.length, "Sam Okafor")).toEqual({
      text: "Concert with Sam Okafor ",
      caret: 24,
    });
  });

  it("adds no second space before what follows", () => {
    const mention = mentionAt("Dinner @no tomorrow", 10)!;
    expect(putName("Dinner @no tomorrow", mention, 10, "Noor Haddad").text).toBe(
      "Dinner Noor Haddad tomorrow",
    );
  });
});

describe("titleParts", () => {
  it("finds a whole name, or a first name, as whole words", () => {
    expect(said(titleParts("Concert with Sam Okafor", [SAM]))).toBe("Concert with [Sam Okafor]");
    expect(said(titleParts("dinner: sam & noor", [SAM, NOOR]))).toBe("dinner: [sam] & [noor]");
    expect(said(titleParts("Samba night", [SAM]))).toBe("Samba night");
    expect(said(titleParts("Sam's birthday, Sam!", [SAM]))).toBe("[Sam]'s birthday, Sam!");
  });

  it("doesn't guess between two of the same first name", () => {
    const other = who(3, "Sam Reyes");
    expect(said(titleParts("Lunch with Sam", [SAM, other]))).toBe("Lunch with Sam");
    expect(said(titleParts("Lunch with Sam Reyes", [SAM, other]))).toBe("Lunch with [Sam Reyes]");
  });
});

describe("reminderParts", () => {
  it("names everybody who isn't in the title", () => {
    expect(said(reminderParts("Concert", [SAM]))).toBe("Concert with [Sam Okafor]");
    expect(said(reminderParts("Concert", [SAM, NOOR]))).toBe(
      "Concert with [Sam Okafor] and [Noor Haddad]",
    );
    expect(said(reminderParts("Dinner with Sam", [SAM, NOOR]))).toBe(
      "Dinner with [Sam] and [Noor Haddad]",
    );
    expect(said(reminderParts("Dinner with Sam", [SAM]))).toBe("Dinner with [Sam]");
    expect(said(reminderParts("  ", []))).toBe("(no title)");
  });
});

describe("the reminder's words", () => {
  it("says when", () => {
    expect([null, 0, 1, 3, 7, 14, 30].map(remindLabel)).toEqual([
      "No reminder",
      "On the day",
      "1 day before",
      "3 days before",
      "1 week before",
      "2 weeks before",
      "30 days before",
    ]);
    expect([0, 1, 3, 7, 14, 30].map((days_left) => untilText({ days_left }))).toEqual([
      "today",
      "tomorrow",
      "in 3 days",
      "in a week",
      "in 2 weeks",
      "in 30 days",
    ]);
  });

  it("offers a stored number of days it doesn't usually", () => {
    expect(remindChoices(5)).toEqual([0, 1, 3, 5, 7, 14, 30]);
    expect(remindChoices(7)).toEqual([0, 1, 3, 7, 14, 30]);
  });
});
