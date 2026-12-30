// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom

// Asking who a new meeting would have: only once it is wanted, once a title has settled, and never an
// older answer over a newer one.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExpectedGuest } from "../../../lib/types";
import { useExpectedGuests, type AskExpected } from "./useExpectedGuests";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const who = (email: string): ExpectedGuest => ({ email, name: null, why: { kind: "named" } });
const NEVER = { me: "me@example.com", organizer: null };

function setUp(ask: AskExpected, wanted = true) {
  return renderHook(
    (p: { title: string; guests: string[]; wanted: boolean }) =>
      useExpectedGuests(
        ask,
        p.wanted,
        { title: p.title, guests: p.guests.map((email) => ({ email })), people: [{ id: 7 }] },
        NEVER,
      ),
    { initialProps: { title: "", guests: [] as string[], wanted } },
  );
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it("asks at once when it is first wanted, and not before", async () => {
  const ask = vi.fn<AskExpected>(async () => [who("sam@example.org")]);
  const { rerender, result } = setUp(ask, false);
  rerender({ title: "Design review", guests: [], wanted: false });
  await pass(1000);
  expect(ask).not.toHaveBeenCalled();
  rerender({ title: "Design review", guests: ["LEE@example.org"], wanted: true });
  await pass(0);
  expect(ask.mock.calls).toEqual([
    [{ title: "Design review", guests: ["lee@example.org"], people: [7] }],
  ]);
  expect(result.current.map((s) => s.email)).toEqual(["sam@example.org"]);
});

it("waits for the title to settle, and drops an answer that comes late", async () => {
  const answers: ((rows: ExpectedGuest[]) => void)[] = [];
  const ask = vi.fn<AskExpected>(() => new Promise((done) => answers.push(done)));
  const { rerender, result } = setUp(ask);
  await pass(0);
  for (const title of ["D", "De", "Design"]) rerender({ title, guests: [], wanted: true });
  await pass(1000);
  expect(ask).toHaveBeenCalledTimes(2);
  await act(async () => answers[1]([who("new@example.org")]));
  await act(async () => answers[0]([who("old@example.org")]));
  expect(result.current.map((s) => s.email)).toEqual(["new@example.org"]);
});

it("leaves out whoever is on the list by now, and the account itself", async () => {
  const ask = vi.fn<AskExpected>(async () =>
    ["sam@example.org", "Me@example.com", "noor@example.org"].map(who),
  );
  const { rerender, result } = setUp(ask);
  await pass(0);
  const before = result.current;
  expect(before.map((s) => s.email)).toEqual(["sam@example.org", "noor@example.org"]);
  rerender({ title: "", guests: [], wanted: true });
  expect(result.current, "the same array while nothing changes").toBe(before);
  rerender({ title: "", guests: ["SAM@example.org"], wanted: true });
  expect(result.current.map((s) => s.email)).toEqual(["noor@example.org"]);
});
