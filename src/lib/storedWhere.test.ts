// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for where a person is stored. The cases are the states Rust can answer with
// (`stored_where.rs`), sending on and off alike, since the words follow the answer and no switch.

import { describe, expect, it } from "vitest";
import { blankRow, modelFromPerson } from "./personDraft";
import {
  asStoredWhere,
  boxesIn,
  closingWords,
  headerNotes,
  labelsApartWords,
  noBoxWords,
  noteOn,
  ownNote,
  thingWords,
} from "./storedWhere";
import type {
  Person,
  StoredAccount,
  StoredAt,
  StoredPlace,
  StoredThing,
  StoredWhere,
} from "./types";

const ME = "me@example.org";
const NO_BOX_ICLOUD = ["school", "former_name", "custom", "location", "work_dates", "met"];

const account = (provider: string, over: Partial<StoredAccount> = {}): StoredAccount => ({
  provider,
  account: ME,
  sends: true,
  no_box: provider === "icloud" ? NO_BOX_ICLOUD : ["location", "met"],
  ...over,
});
const place = (provider: string, over: Partial<StoredPlace> = {}): StoredPlace => ({
  provider,
  account: ME,
  current: true,
  labels: true,
  ...over,
});
const at = (state: StoredAt["state"], over: Partial<StoredAt> = {}): StoredAt => ({
  state,
  other: false,
  lacks: [],
  ...over,
});
const older = { other: true };
const notes = (...states: StoredAt[]): StoredThing => ({ field: "notes", id: null, at: states });

const inBoth: StoredWhere = {
  accounts: [account("google"), account("icloud")],
  places: [place("google"), place("icloud")],
  elsewhere: false,
  things: [],
};
const inGoogle: StoredWhere = {
  ...inBoth,
  accounts: [account("google")],
  places: [place("google")],
};

const person = (over: Partial<Person> = {}): Person => ({
  id: 1,
  uid: "1".padStart(32, "0"),
  display_name: "Ada Example",
  given_name: "Ada",
  middle_name: "",
  family_name: "Example",
  name_prefix: "",
  name_suffix: "",
  birthday: null,
  leap_day: null,
  met_where: "",
  met_on: null,
  notes: "",
  starred: false,
  trashed_at: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-20T10:00:00Z",
  details: [],
  labels: [],
  last_met: null,
  timeline: { entries: [], next: null },
  sources: [],
  projects: [],
  ...over,
});

describe("thingWords", () => {
  it("says which linked places a thing is in", () => {
    const said = (...states: StoredAt[]) => thingWords(inBoth, notes(...states));
    expect(said(at("same"), at("same"))).toBeNull();
    expect(said(at("not_there"), at("not_there"))).toBe("Only in PM");
    expect(said(at("same"), at("not_there"))).toBe("In PM and Google, not iCloud");
    expect(said(at("not_there"), at("same"))).toBe("In PM and iCloud, not Google");
  });

  it("never names an account that isn't linked", () => {
    const said = thingWords(inGoogle, notes(at("not_there")));
    expect(said).toBe("Only in PM");
    expect(thingWords(inGoogle, notes(at("waiting")))).toBe("Waiting to go to Google");
  });

  it("promises only what Rust says is on its way", () => {
    const said = (...states: StoredAt[]) => thingWords(inBoth, notes(...states));
    expect(said(at("waiting"), at("waiting"))).toBe("Waiting to go to Google and iCloud");
    expect(said(at("waiting"), at("same"))).toBe("In PM and iCloud. Waiting to go to Google");
    expect(said(at("waiting"), at("not_there"))).toBe("Only in PM. Waiting to go to Google");
    expect(said(at("not_there", older), at("same"))).toBe(
      "In PM and iCloud, not Google. Google has a different one",
    );
    // An older one that is about to be replaced needs no words of its own.
    expect(said(at("waiting", older), at("same"))).toBe(
      "In PM and iCloud. Waiting to go to Google",
    );
  });

  it("says a question, an unanswered send and what a place has no box for", () => {
    const said = (...states: StoredAt[]) => thingWords(inBoth, notes(...states));
    expect(said(at("asked", older), at("same"))).toBe(
      "In PM and iCloud. Waiting for your answer about Google in Changes to check",
    );
    expect(said(at("same"), at("unheard"))).toBe("In PM and Google. Sent to iCloud, no answer yet");
    // It may be in iCloud, so it isn't "only" anywhere.
    expect(said(at("not_there"), at("unheard"))).toBe(
      "In PM, not Google. Sent to iCloud, no answer yet",
    );
    expect(said(at("same"), at("partly", { lacks: ["dates"] }))).toBe(
      "iCloud has it without its dates",
    );
    expect(said(at("partly", { lacks: ["date"] }), at("same"))).toBe(
      "Google has it without one of its dates",
    );
  });

  it("doesn't say only in PM when a copy PM can't vouch for may have it", () => {
    const stored = { ...inGoogle, elsewhere: true };
    expect(thingWords(stored, notes(at("not_there")))).toBe("In PM, not Google");
  });

  it("names the address when two accounts of one provider are linked", () => {
    const other = "work@example.org";
    const two: StoredWhere = {
      ...inBoth,
      accounts: [account("google"), account("google", { account: other })],
      places: [place("google"), place("google", { account: other })],
    };
    expect(thingWords(two, notes(at("same"), at("not_there")))).toBe(
      `In PM and Google (${ME}), not Google (${other})`,
    );
  });
});

describe("the notes and the closing line", () => {
  it("finds a thing by its field and id", () => {
    const stored = {
      ...inBoth,
      things: [{ field: "detail" as const, id: 7, at: [at("same"), at("not_there")] }],
    };
    expect(noteOn(stored, "detail", 7)).toBe("In PM and Google, not iCloud");
    expect(noteOn(stored, "detail", 8)).toBeNull();
    expect(noteOn(stored, "notes")).toBeNull();
    expect(noteOn(null, "notes")).toBeNull();
  });

  it("says the rest once, naming only the linked places", () => {
    expect(closingWords(inBoth, person())).toBe("Everything here is in PM, Google and iCloud.");
    expect(closingWords(inGoogle, person())).toBe("Everything here is in PM and Google.");
    const noted = { ...inBoth, things: [notes(at("same"), at("not_there"))] };
    expect(closingWords(noted, person())).toBe("Everything else here is in PM, Google and iCloud.");
    // What is PM's own has a note of its own too.
    for (const own of [{ met_where: "Leeds" }, { projects: ["Atlas"] }, { leap_day: "mar1" }]) {
      expect(closingWords(inGoogle, person(own as Partial<Person>))).toMatch(/^Everything else/);
    }
  });

  it("dates what it knows of an account it isn't reading", () => {
    const paused = { ...inGoogle, places: [place("google", { current: false })] };
    expect(closingWords(paused, person())).toBe(
      "Everything here is in PM and Google, as PM last read it.",
    );
  });

  // Someone in no account, not sent to one yet, or deleted there: one line, never an "Only in PM" that
  // suggests the rest is somewhere else.
  it("says nothing with nothing linked, and once for someone only PM has", () => {
    const none: StoredWhere = { ...inBoth, accounts: [], places: [] };
    expect(closingWords(none, person())).toBeNull();
    expect(ownNote(none)).toBeNull();
    const onlyPm = { ...inBoth, places: [] };
    expect(closingWords(onlyPm, person({ met_where: "Leeds" }))).toBe(
      "Everything here is only in PM.",
    );
    expect(ownNote(onlyPm)).toBeNull();
    // Switched off for them: Sources says so, and PM can't say what is there.
    const off = { ...inBoth, places: [], elsewhere: true };
    expect(closingWords(off, person())).toBeNull();
    expect(ownNote(off)).toBe("Only in PM");
  });

  it("gathers the header's notes by what they say", () => {
    const stored: StoredWhere = {
      ...inBoth,
      things: [
        { field: "star", id: null, at: [at("same"), at("not_there")] },
        { field: "detail", id: 5, at: [at("same"), at("not_there")] },
        { field: "label", id: 2, at: [at("waiting"), at("waiting")] },
        { field: "label", id: 3, at: [at("same"), at("not_there", older)] },
      ],
    };
    const who = person({
      starred: true,
      labels: [
        { id: 2, name: "Friends" },
        { id: 3, name: "Tea" },
      ],
      details: [{ ...detail, id: 5, kind: "former_name", value: "Ada Sample" }],
    });
    expect(headerNotes(stored, who)).toEqual([
      "Former name “Ada Sample”, star: in PM and Google, not iCloud",
      "Label “Friends”: waiting to go to Google and iCloud",
      "Label “Tea”: in PM and Google, not iCloud. iCloud has it under its old name",
    ]);
    expect(headerNotes(null, who)).toEqual([]);
    // Labels that stand alike are named as one thing.
    const alike = {
      ...stored,
      things: [2, 3].map((id) => ({ ...stored.things[1], field: "label", id })),
    };
    expect(headerNotes(alike as StoredWhere, who)).toEqual([
      "Labels “Friends” and “Tea”: in PM and Google, not iCloud",
    ]);
  });

  it("says once that labels aren't kept in step", () => {
    const stored = { ...inBoth, places: [place("google", { labels: false }), place("icloud")] };
    const who = person({ labels: [{ id: 2, name: "Friends" }] });
    expect(labelsApartWords(stored, who)).toBe("Labels aren't kept in step with Google");
    expect(closingWords(stored, who)).toMatch(/^Everything else/);
    expect(labelsApartWords(stored, person())).toBeNull();
  });

  it("takes only an answer for one", () => {
    expect(asStoredWhere([])).toBeNull();
    expect(asStoredWhere(undefined)).toBeNull();
    expect(asStoredWhere(inBoth)).toBe(inBoth);
  });
});

const detail = {
  id: 1,
  kind: "email" as const,
  label: "",
  value: "ada@example.org",
  parts: null,
  from_date: null,
  to_date: null,
  is_current: false,
  position: 0,
};

describe("the editor's notes", () => {
  const google = { provider: "google", account: ME };
  const icloud = { provider: "icloud", account: ME };

  it("says what an account the person is in has no place for", () => {
    const linked = inBoth.accounts;
    expect(noBoxWords(linked, [google, icloud], "school")).toBe(
      "iCloud has no place for schools; this stays in PM and Google.",
    );
    expect(noBoxWords(linked, [google, icloud], "location")).toBe(
      "Google and iCloud have no place for “Where they are now”; this stays in PM.",
    );
    expect(noBoxWords(linked, [icloud], "school")).toBe(
      "iCloud has no place for schools; this stays in PM.",
    );
    expect(noBoxWords(linked, [google], "school")).toBeNull();
    expect(noBoxWords(linked, [], "school")).toBeNull();
    expect(noBoxWords([], [google, icloud], "school")).toBeNull();
  });

  it("speaks to you on your own record", () => {
    expect(noBoxWords(inBoth.accounts, [google, icloud], "location", true)).toBe(
      "Google and iCloud have no place for “Where you are now”; this stays in PM.",
    );
  });

  it("doesn't count where you met on your own record, which doesn't show it", () => {
    const met = person({ met_where: "Leeds", met_on: "2019" });
    expect(closingWords(inGoogle, met)).toMatch(/^Everything else/);
    expect(closingWords(inGoogle, { ...met, is_me: true })).toBe(
      "Everything here is in PM and Google.",
    );
  });

  it("doesn't say it goes to an account PM isn't sending to", () => {
    const linked = [account("google", { sends: false }), account("icloud")];
    expect(noBoxWords(linked, [google, icloud], "school")).toBe(
      "iCloud has no place for schools; this stays in PM.",
    );
  });

  it("asks about a section's rows as soon as they are there", () => {
    const model = modelFromPerson(null);
    expect(boxesIn(model, "work")).toEqual([]);
    expect(boxesIn(model, "met")).toEqual([]);
    const work = blankRow("work");
    const rows = [work, blankRow("school"), blankRow("former_name"), blankRow("nickname")];
    expect(boxesIn({ ...model, rows }, "work")).toEqual(["school"]);
    expect(boxesIn({ ...model, rows }, "name")).toEqual(["former_name"]);
    const dated = { ...work, from: { day: "", month: "", year: "2019" } };
    expect(boxesIn({ ...model, rows: [dated] }, "work")).toEqual(["work_dates"]);
    expect(boxesIn({ ...model, metWhere: "Leeds" }, "met")).toEqual(["met"]);
  });
});
