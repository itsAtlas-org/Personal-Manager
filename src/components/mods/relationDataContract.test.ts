// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contract of who knows whom (#1406) held to its examples: tests/people-relations-fixtures.json says
// what each call takes, answers and refuses, and the mod kit's reader (src/kit/relationData.ts) must agree
// with it. PM's Rust side reads the same file (src-tauri/src/mods/api/relation_tests.rs). It lives here and
// not in src/kit for the reason mapDataContract.test.ts gives.

import { describe, expect, it } from "vitest";
import fixtures from "../../../tests/people-relations-fixtures.json";
import {
  PEOPLE_PER_PAGE,
  RELATION_CALL,
  RELATION_EVENT,
  RELATIONS_PERMISSION,
  RelationAnswerError,
  readRelationsPage,
} from "../../kit/relationData";
import { MOD_EVENTS } from "./modBridge";

describe("the examples of who knows whom", () => {
  it("name every call and event, and no other, each under the one permission", () => {
    expect(Object.keys(fixtures.calls).sort()).toEqual(Object.values(RELATION_CALL).sort());
    expect(Object.keys(fixtures.events)).toEqual(Object.values(RELATION_EVENT));
    expect(MOD_EVENTS).toContain(RELATION_EVENT.changed);
    for (const example of [...Object.values(fixtures.calls), ...Object.values(fixtures.events)]) {
      expect(example.permission).toBe(RELATIONS_PERMISSION);
    }
    expect(fixtures.limits).toEqual({ peoplePerPage: PEOPLE_PER_PAGE });
  });

  it("are what the kit's reader accepts, field for field, less what a later PM adds", () => {
    const { accepted } = fixtures.calls["people.relations"].replies;
    expect(accepted.length).toBeGreaterThan(1);
    for (const example of accepted) {
      expect(readRelationsPage(example)).toEqual(example);
      expect(readRelationsPage({ ...example, later: 1 })).toEqual(example);
    }
  });

  it("are refused where they should be, without repeating the answer", () => {
    for (const { why, reply } of fixtures.calls["people.relations"].replies.refused) {
      expect(() => readRelationsPage(reply), why).toThrow(RelationAnswerError);
      expect(() => readRelationsPage(reply), why).not.toThrow(/Baker|Cooper|Sister/);
    }
    const one = fixtures.calls["people.relations"].replies.accepted[1].people[0];
    const people = Array.from({ length: PEOPLE_PER_PAGE + 1 }, () => one);
    expect(() => readRelationsPage({ people, next: null, others: 0 })).toThrow(RelationAnswerError);
  });
});
