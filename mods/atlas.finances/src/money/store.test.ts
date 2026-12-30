// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store over a fake PM that keeps storage by PM's own revision rule: what is kept, what is sent to
// the Calendar and when, and what happens when either can't be done.

import { afterEach, describe, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, sub, type MemoryPm } from "../testing";
import type { Entry } from "./calendar";
import type { SyncItem } from "./google";
import type { Layout } from "../statement/layout";
import { createMoneyStore } from "./store";
import type { MoneyStore, Subscription, SubscriptionDraft, Waiting } from "./types";

let store: MoneyStore;
let today: string;
let timers: (() => void)[];

afterEach(() => {
  store.close();
  connectPm(null);
});

async function open(items?: unknown, answers = {}): Promise<MemoryPm> {
  const seed = items === undefined ? {} : { subscriptions: items };
  const pm = await memoryPm({ seed, answers });
  today = "2026-12-20";
  timers = [];
  let ids = 0;
  store = createMoneyStore({
    today: () => today,
    newId: () => `new${(ids += 1)}`,
    setTimer: (run) => timers.push(run),
    clearTimer: () => (timers = []),
  });
  void store.start();
  await settled(pm);
  return pm;
}

const settled = async (pm: MemoryPm) => {
  await pm.quiet();
  await store.idle();
};

const draftOf = (change: Partial<Subscription> = {}): SubscriptionDraft => {
  const draft: Partial<Subscription> = sub(change);
  delete draft.id;
  delete draft.stopped;
  delete draft.source;
  return draft as SubscriptionDraft;
};

const kept = (pm: MemoryPm) => pm.storage.get("subscriptions")?.value;
const sets = (pm: MemoryPm) =>
  pm.of("calendar.overlay.set").map((c) => (c.args as { entries: Entry[] }).entries);
const last = (pm: MemoryPm) => sets(pm).slice(-1)[0];

describe("the store", () => {
  it("starts with what is kept and puts its dates on the Calendar", async () => {
    const pm = await open({ v: 1, items: [sub()] });
    expect(store.get()).toEqual({
      ready: true,
      subscriptions: [sub()],
      waiting: [],
      google: { on: false, problem: false, changes: [] },
      statements: { payments: [], layouts: [], answered: [], locked: false },
      amounts: true,
      locked: false,
      notice: null,
    });
    expect(sets(pm)).toHaveLength(1);
    expect(sets(pm)[0][0].id).toBe("a1:2026-12-15");
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("keeps what is added, changed, stopped and deleted, and sends the dates after each", async () => {
    const pm = await open();
    store.add(draftOf());
    expect(store.get().subscriptions).toEqual([sub({ id: "new1" })]);
    await settled(pm);
    expect(kept(pm)).toEqual({ v: 1, items: [sub({ id: "new1" })] });
    expect(last(pm)).toHaveLength(25);

    store.change("new1", draftOf({ amount: 1299 }));
    await settled(pm);
    expect(last(pm)[0].label).toContain("12.99");

    store.stop("new1");
    await settled(pm);
    expect(kept(pm)).toEqual({
      v: 1,
      items: [sub({ id: "new1", amount: 1299, stopped: "2026-12-20" })],
    });
    expect(last(pm)).toEqual([]);

    // Changing one that was stopped is how it is started again.
    store.change("new1", draftOf());
    await settled(pm);
    expect(store.get().subscriptions).toEqual([sub({ id: "new1" })]);

    store.remove("new1");
    await settled(pm);
    expect(kept(pm)).toEqual({ v: 1, items: [] });
    expect(last(pm)).toEqual([]);
  });

  it("sends several changes made at once as one", async () => {
    const pm = await open();
    for (let i = 0; i < 5; i += 1) store.add(draftOf());
    await settled(pm);
    expect(store.get().subscriptions).toHaveLength(5);
    expect(pm.of("storage.set")).toHaveLength(1);
    expect(sets(pm)).toHaveLength(2);
  });

  it("makes a change again on top of what another window wrote", async () => {
    const pm = await open({ v: 1, items: [sub()] });
    pm.storage.set("subscriptions", {
      value: { v: 1, items: [sub(), sub({ id: "theirs" })] },
      revision: 2,
    });
    store.add(draftOf());
    await settled(pm);
    expect(store.get().subscriptions.map((s) => s.id)).toEqual(["a1", "theirs", "new1"]);
    expect(kept(pm)).toEqual({ v: 1, items: store.get().subscriptions });
    expect(store.get().notice).toBeNull();
  });

  it("takes back what couldn't be stored, from the Calendar too, and says so", async () => {
    const pm = await open({ v: 1, items: [sub()] });
    pm.answer("storage.set", refuse("MOD-4002", "There is no room."));
    store.remove("a1");
    await settled(pm);
    expect(store.get().subscriptions).toEqual([sub()]);
    expect(store.get().notice).toBe("Your change wasn't saved. There is no room.");
    expect(last(pm)).toHaveLength(25);
    store.dismissNotice();
    expect(store.get().notice).toBeNull();
  });

  it("leaves what it can't read alone: nothing is written, and the Calendar keeps its dates", async () => {
    const pm = await open({ v: 9, items: [] });
    expect(store.get()).toMatchObject({ ready: true, locked: true, subscriptions: [] });
    store.add(draftOf());
    store.remove("a1");
    await settled(pm);
    expect(kept(pm)).toEqual({ v: 9, items: [] });
    expect(sets(pm)).toEqual([]);
  });

  it("says when the Calendar couldn't be brought up to date, and keeps the change", async () => {
    const pm = await open(undefined, { "calendar.overlay.set": refuse("MOD-1003", "Not that.") });
    store.add(draftOf());
    await settled(pm);
    expect(store.get().notice).toMatch(/^The dates on PM's Calendar .* Not that\.$/);
    expect(kept(pm)).toEqual({ v: 1, items: [sub({ id: "new1" })] });
  });

  it("refuses a draft it couldn't read back", async () => {
    const pm = await open();
    store.add(draftOf({ amount: 1.5 }));
    await settled(pm);
    expect(store.get().subscriptions).toEqual([]);
    expect(store.get().notice).toBe("That subscription can't be kept as it is.");
  });

  it("counts on when a new day begins while the page is open, and not before", async () => {
    const pm = await open({ v: 1, items: [sub()] });
    timers.shift()?.();
    await settled(pm);
    expect(sets(pm)).toHaveLength(1);
    today = "2027-01-01";
    timers.shift()?.();
    await settled(pm);
    expect(sets(pm)).toHaveLength(2);
    expect(sets(pm)[1][0].date).toBe("2027-01-15");
  });
});

describe("what is brought in from a calendar", () => {
  const event = (change: Partial<Omit<Waiting, "id">> = {}): Omit<Waiting, "id"> => ({
    source: "film@example.com",
    name: "Example Film",
    next: "2027-05-09",
    repeat: { every: 1, unit: "year" },
    ...change,
  });
  const waiting = (pm: MemoryPm) => pm.storage.get("waiting")?.value;

  it("waits, stored, until it has an amount, and is a subscription then", async () => {
    const pm = await open();
    store.bringIn([event()]);
    await settled(pm);
    expect(waiting(pm)).toEqual({ v: 1, items: [{ id: "new1", ...event() }] });
    expect(store.get().subscriptions).toEqual([]);
    store.finish("new1", draftOf({ name: "Example Film", from: "2027-05-09", unit: "year" }));
    await settled(pm);
    expect(waiting(pm)).toEqual({ v: 1, items: [] });
    expect(kept(pm)).toMatchObject({
      items: [{ id: "new2", name: "Example Film", source: "film@example.com" }],
    });
    expect(last(pm)[0].date).toBe("2027-05-09");
    // Changed later, it still knows where it came from.
    store.change("new2", draftOf({ name: "Films" }));
    await settled(pm);
    expect(kept(pm)).toMatchObject({ items: [{ name: "Films", source: "film@example.com" }] });
  });

  it("is there once, whether it waits or is a subscription, and says so", async () => {
    const pm = await open({ v: 1, items: [sub({ source: "music@example.com" })] });
    store.bringIn([event(), event({ source: "music@example.com" }), event({ source: null })]);
    store.bringIn([event(), event({ source: null }), event({ source: null, next: "2027-06-09" })]);
    await settled(pm);
    expect(store.get().waiting.map((w) => [w.source, w.next])).toEqual([
      ["film@example.com", "2027-05-09"],
      [null, "2027-05-09"],
      [null, "2027-06-09"],
    ]);
    expect(store.get().notice).toBe("2 were here already.");
  });

  it("waits for the list to be read when it comes with the tab's first moment", async () => {
    const pm = await memoryPm({
      seed: { subscriptions: { v: 1, items: [sub({ source: "music@example.com" })] } },
    });
    let ids = 0;
    store = createMoneyStore({
      today: () => "2026-12-20",
      newId: () => `new${++ids}`,
      setTimer: () => 0,
      clearTimer: () => {},
    });
    const started = store.start();
    store.bringIn([event()]);
    store.bringIn([event({ source: "music@example.com" })]);
    await started;
    await settled(pm);
    expect(store.get().waiting).toEqual([{ id: "new1", ...event() }]);
    expect(waiting(pm)).toEqual({ v: 1, items: [{ id: "new1", ...event() }] });
    // One alone that is there already is said too.
    store.bringIn([event()]);
    expect(store.get().notice).toBe("That event is here already.");
  });

  it("keeps one whose draft can't be kept, and drops one that is left out", async () => {
    const pm = await open();
    store.bringIn([event()]);
    store.finish("new1", draftOf({ name: " " }));
    expect(store.get().waiting).toHaveLength(1);
    store.leaveOut("new1");
    await settled(pm);
    expect(waiting(pm)).toEqual({ v: 1, items: [] });
    expect(kept(pm)).toBeUndefined();
  });

  it("never writes over waiting ones it can't read", async () => {
    const pm = await memoryPm({ seed: { waiting: { v: 9 } } });
    store = createMoneyStore({
      today: () => "2026-12-20",
      newId: () => "x",
      setTimer: () => 0,
      clearTimer: () => {},
    });
    void store.start();
    await settled(pm);
    store.bringIn([event()]);
    await settled(pm);
    expect(waiting(pm)).toEqual({ v: 9 });
    expect(store.get().notice).toMatch(/couldn't be kept/);
  });

  it("says why PM's list doesn't open", async () => {
    const pm = await open(undefined, {
      "ui.pickCalendarEvents": refuse("MOD-3001", "Something else is open."),
    });
    store.pick();
    await settled(pm);
    expect(store.get().notice).toBe("Something else is open.");
    pm.answer("ui.pickCalendarEvents", { opened: true });
    store.dismissNotice();
    store.pick();
    await settled(pm);
    expect(pm.of("ui.pickCalendarEvents").slice(-1)[0].args).toEqual({});
    expect(store.get().notice).toBeNull();
  });
});

describe("Google Calendar", () => {
  const lists = (pm: MemoryPm) =>
    pm.of("calendar.sync.set").map((c) => (c.args as { items: SyncItem[] }).items);
  const renamed = {
    key: "a1",
    gone: false,
    title: "Music for all",
    start: null,
    repeat: null,
    lines: null,
  };
  const on = { on: true, problem: false, changes: [renamed] };

  it("PM gets the list after every change, without the amounts when they are left out", async () => {
    const pm = await open({ v: 1, items: [sub(), sub({ id: "b2", stopped: "2026-10-01" })] });
    expect(lists(pm)).toHaveLength(1);
    expect(lists(pm)[0].map((i) => i.key)).toEqual(["a1"]);
    expect(lists(pm)[0][0].lines).toEqual(["Amount: 10.99 GBP"]);
    store.setAmounts(false);
    await settled(pm);
    expect(lists(pm)[1][0].lines).toEqual([]);
    expect(pm.storage.get("settings")?.value).toEqual({ v: 1, amounts: false });
    // Opened again, it is still so.
    store.stop("a1");
    await settled(pm);
    expect(lists(pm)[2]).toEqual([]);
  });

  it("a setting that can't be read sends no list, so no amount slips out", async () => {
    const pm = await memoryPm({
      seed: { subscriptions: { v: 1, items: [sub()] }, settings: { v: 9 } },
    });
    store = createMoneyStore({
      today: () => "2026-12-20",
      newId: () => "new",
      setTimer: () => 0,
      clearTimer: () => {},
    });
    void store.start();
    await settled(pm);
    expect(sets(pm)).toHaveLength(1);
    expect(lists(pm)).toEqual([]);
  });

  it("a change made there is only shown, until it is taken over", async () => {
    const pm = await open(
      { v: 1, items: [sub()] },
      { "calendar.sync.get": on, "calendar.sync.keep": { kept: true } },
    );
    expect(store.get().google).toEqual(on);
    expect(store.get().subscriptions).toEqual([sub()]);
    pm.answer("calendar.sync.get", { ...on, changes: [] });
    store.takeChange("a1", draftOf({ name: "Music for all" }));
    expect(store.get().google.changes).toEqual([]);
    await settled(pm);
    expect(store.get().subscriptions).toEqual([sub({ name: "Music for all" })]);
    // The new list is there before PM is told to write it.
    const order = pm.calls.map((c) => c.method).filter((m) => m.startsWith("calendar.sync."));
    expect(order.slice(-3)).toEqual([
      "calendar.sync.set",
      "calendar.sync.keep",
      "calendar.sync.get",
    ]);
    expect(pm.of("calendar.sync.keep")[0].args).toEqual({ key: "a1" });
  });

  it("keeping mine changes nothing here, and PM's word of a change is asked about", async () => {
    const pm = await open(
      { v: 1, items: [sub()] },
      { "calendar.sync.keep": { kept: true }, "ui.openCalendarSync": { opened: true } },
    );
    expect(store.get().google.changes).toEqual([]);
    pm.answer("calendar.sync.get", on);
    store.googleChanged();
    await settled(pm);
    expect(store.get().google.changes).toHaveLength(1);
    pm.answer("calendar.sync.get", { ...on, changes: [] });
    store.keepMine("a1");
    await settled(pm);
    expect(store.get().subscriptions).toEqual([sub()]);
    expect(pm.of("calendar.sync.keep")).toHaveLength(1);
    store.openGoogle();
    await settled(pm);
    expect(pm.of("ui.openCalendarSync")).toHaveLength(1);
    // An answer that isn't one leaves what is shown.
    pm.answer("calendar.sync.get", { on: "yes" });
    store.googleChanged();
    await settled(pm);
    expect(store.get().google.on).toBe(true);
  });
});

describe("bank statements", () => {
  const layout: Layout = {
    mark: "date|what|amount",
    date: 0,
    order: "dmy",
    text: 1,
    amount: { kind: "one", column: 2, minusOut: true },
    fee: null,
    feeInside: false,
    currencies: null,
    currency: "GBP",
    account: "Main",
  };
  const pay = (day: string, amount: number) => ({
    day,
    amount,
    currency: "GBP",
    text: "Example Shop",
    account: "",
  });
  const file = [pay("2026-11-02", -500), pay("2026-11-01", -300)];

  it("a file's payments are kept once, with how it is laid out, and never on the Calendar", async () => {
    const pm = await open();
    store.addStatement(layout, file);
    await settled(pm);
    expect(store.get().notice).toBe("2 payments came in.");
    store.addStatement({ ...layout, order: "mdy" }, [pay("2026-11-03", -1), ...file]);
    await settled(pm);
    expect(store.get().notice).toBe(
      "1 payment came in. 2 were here already and aren't counted again.",
    );
    expect(store.get().statements.payments.map((p) => [p.day, p.account])).toEqual([
      ["2026-11-03", "Main"],
      ["2026-11-02", "Main"],
      ["2026-11-01", "Main"],
    ]);
    expect(store.get().statements.layouts).toEqual([{ ...layout, order: "mdy" }]);
    expect(last(pm)).toEqual([]);
    // Both keys are ones PM's assistant doesn't read.
    expect([...pm.storage.keys()].sort()).toEqual(["private-payments", "private-statements"]);
    const seed = Object.fromEntries([...pm.storage].map(([key, row]) => [key, row.value]));
    store.close();
    const later = await memoryPm({ seed });
    store = createMoneyStore({
      today: () => today,
      newId: () => "x",
      setTimer: () => 0,
      clearTimer: () => {},
    });
    void store.start();
    await settled(later);
    expect(store.get().statements.payments).toHaveLength(3);
  });

  it("one account's payments go without the others'", async () => {
    const pm = await open();
    store.addStatement(layout, file);
    store.addStatement({ ...layout, account: "Card" }, file);
    store.forgetAccount("Main");
    await settled(pm);
    expect(store.get().statements.payments.map((p) => p.account)).toEqual(["Card", "Card"]);
  });

  it("a suggestion that was answered is remembered, and added only on a yes", async () => {
    const pm = await open();
    store.notOne("EXAMPLE FILM GBP 1month 1");
    expect(store.get().subscriptions).toEqual([]);
    store.addFound("EXAMPLE MUSIC GBP 1month 1", draftOf());
    await settled(pm);
    expect(store.get().subscriptions).toHaveLength(1);
    expect(store.get().statements.answered).toEqual([
      "EXAMPLE FILM GBP 1month 1",
      "EXAMPLE MUSIC GBP 1month 1",
    ]);
  });

  it("what can't be read is left alone", async () => {
    const pm = await memoryPm({ seed: { "private-payments": { v: 9 } } });
    today = "2026-12-20";
    store = createMoneyStore({
      today: () => today,
      newId: () => "x",
      setTimer: () => 0,
      clearTimer: () => {},
    });
    void store.start();
    await settled(pm);
    expect(store.get().statements.locked).toBe(true);
    store.addStatement(layout, file);
    await settled(pm);
    expect(pm.storage.get("private-payments")?.value).toEqual({ v: 9 });
    expect(pm.storage.has("private-statements")).toBe(false);
  });
});
