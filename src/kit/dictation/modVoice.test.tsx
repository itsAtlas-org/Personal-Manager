// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Speaking into a box of a mod's page, over the bridge as PM's page and backend keep it (`fakePm`). What the
// host does with keys, presses and places is tested where PM's own windows mount it
// (components/DictationHost.test.tsx); this is what is different in a frame.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DictationEvent } from "../../lib/types";
import { ACK_DELAY_MS, connectWith, type ModHost } from "../host";
import { BACKEND_EVENT_WINDOW, fakePm, type FakePm } from "../fakePm";
import { ModDictation } from "./ModDictation";
import { VOICE_CALL } from "./modVoice";

let pm: FakePm;
let host: ModHost;
let on: boolean;
let calls: { method: string; args: unknown }[];
/** What PM answers `voice.start` with: a number, or its reason not to. */
let begins: { id: number; company: string | null; live: boolean; checked?: boolean } | string;
/** Whether PM knows that somebody else may be heard. */
let others: boolean;
/** Sent by PM before its answer to `voice.start`. */
let before: DictationEvent[];

const settle = () => act(() => pm.settle());
const hear = async (id: number, ...events: DictationEvent[]) => {
  for (const event of events) pm.emit("voice.heard", { id, event });
  await settle();
};
const asked = (method: string) => calls.filter((c) => c.method === method).map((c) => c.args);
const stops = () => asked(VOICE_CALL.stop);

beforeEach(async () => {
  on = true;
  others = true;
  calls = [];
  before = [];
  begins = { id: 7, company: null, live: true };
  pm = fakePm((method, args) => {
    calls.push({ method, args });
    if (method === VOICE_CALL.status)
      return { kind: "value", value: { on, ...(others && { others }) } };
    if (method === VOICE_CALL.stop) return { kind: "value", value: null };
    if (typeof begins === "string") {
      return { kind: "error", error: { code: "MOD-2004", message: begins } };
    }
    for (const event of before) pm.emit("voice.heard", { id: begins.id, event });
    return { kind: "value", value: begins };
  });
  const connecting = connectWith(pm.env);
  await pm.settle();
  host = await connecting;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  document.elementsFromPoint = () => (document.activeElement ? [document.activeElement] : []);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 10,
    top: 100,
    width: 400,
    height: 36,
    right: 410,
    bottom: 136,
    x: 10,
    y: 100,
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Note");
const speak = () => screen.queryByRole("button", { name: "Speak" });
async function open() {
  render(
    <>
      <ModDictation host={host} />
      <textarea aria-label="Note" />
    </>,
  );
  await settle();
  act(() => box().focus());
}
async function press() {
  fireEvent.click(screen.getByRole("button", { name: "Speak" }));
  await settle();
}

describe("the microphone in a mod's page", () => {
  it("is there while the Voice mod runs, and follows it", async () => {
    on = false;
    await open();
    expect(speak()).toBeNull();
    on = true;
    pm.emit("voice.changed", {});
    await settle();
    expect(speak()).not.toBeNull();
    on = false;
    pm.emit("voice.changed", {});
    await settle();
    expect(speak()).toBeNull();
  });

  it("shows what somebody else said, where PM tells it", async () => {
    begins = { id: 7, company: null, live: true, checked: true };
    await open();
    await press();
    await hear(7, { kind: "open" }, { kind: "saying", text: "turn that" });
    expect(screen.getByText("turn that")).toBeTruthy();
    expect(box().value).toBe("");
    await hear(7, { kind: "another", text: "Turn that down!" }, { kind: "saying", text: "" });
    expect(screen.getByText("Turn that down!")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "That was me" }));
    await settle();
    expect(box().value).toBe("Turn that down!");
  });

  it("asks an older PM for nothing it would refuse", async () => {
    others = false;
    await open();
    await press();
    expect(asked(VOICE_CALL.start)).toEqual([{}]);
  });

  it("goes when the person takes the permission back, and comes with a yes", async () => {
    await open();
    expect(speak()).not.toBeNull();
    on = false;
    pm.emit("grants.changed", {});
    await settle();
    expect(speak()).toBeNull();
  });

  it("writes what PM hears into the box, and ends with PM", async () => {
    await open();
    await press();
    expect(asked(VOICE_CALL.start)).toEqual([{ others: true }]);
    await hear(7, { kind: "open" }, { kind: "words", done: [], text: "buy mil" });
    expect(box().value).toBe("buy mil");
    expect(screen.getByRole("status").textContent).toContain("Listening");
    fireEvent.click(screen.getByRole("button", { name: "Stop listening" }));
    await settle();
    expect(stops()).toEqual([{ id: 7 }]);
    await hear(
      7,
      { kind: "words", done: ["Buy um buy milk."], text: "" },
      { kind: "tidying", sent_to: "OpenAI" },
      { kind: "tidied", text: "Buy milk." },
      { kind: "over", why: null, again: null },
    );
    expect(box().value).toBe("Buy milk.");
    // PM asks no model before the page has said that it shows which one.
    expect(stops()).toEqual([{ id: 7 }, { id: 7, tidy: true }]);
    expect(speak()).not.toBeNull();
  });

  it("loses nothing that came before PM's answer, and hears nobody else's", async () => {
    before = [{ kind: "open" }, { kind: "words", done: [], text: "first" }];
    await open();
    pm.emit("voice.heard", { id: 6, event: { kind: "words", done: ["An older one."], text: "" } });
    await press();
    expect(box().value).toBe("first");
    await hear(6, { kind: "words", done: ["An older one."], text: "" });
    await hear(8, { kind: "words", done: ["Not asked for."], text: "" });
    expect(box().value).toBe("first");
  });

  it("says why PM doesn't listen, in PM's own words", async () => {
    begins = "PM is recording a meeting. Stop that first to speak into a text box.";
    await open();
    await press();
    expect(screen.getByText(begins)).toBeTruthy();
    expect(speak()).not.toBeNull();
  });

  it("asks again for what couldn't be sent, by its number", async () => {
    begins = { id: 7, company: "OpenRouter", live: false };
    await open();
    await press();
    await hear(7, { kind: "open" }, { kind: "over", why: "No connection.", again: 7 });
    begins = { id: 8, company: "OpenRouter", live: false };
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(asked(VOICE_CALL.start)).toEqual([{ others: true }, { again: 7, others: true }]);
    await hear(
      8,
      { kind: "words", done: ["There it is."], text: "" },
      { kind: "over", why: null, again: null },
    );
    expect(box().value).toBe("There it is.");
  });

  it("stops when the page was too slow for what PM said", async () => {
    await open();
    await press();
    // Nothing is acknowledged while the page's clock stands still.
    for (let i = 0; i < BACKEND_EVENT_WINDOW + 5; i++) {
      pm.emit("voice.heard", { id: 7, event: { kind: "level", level: 0.1 } });
    }
    await settle();
    await act(async () => pm.clock.advance(ACK_DELAY_MS));
    await settle();
    await hear(7, { kind: "level", level: 0.1 });
    expect(stops()).toEqual([{ id: 7, drop: true }]);
    expect(screen.getByText(/too busy to keep up/)).toBeTruthy();
  });

  it("is gone with PM's goodbye", async () => {
    await open();
    await press();
    await hear(7, { kind: "open" });
    pm.emit("session.closed", { reason: "paused" });
    await settle();
    expect(speak()).toBeNull();
    expect(screen.queryByText("Listening")).toBeNull();
  });

  it("isn't there with a PM that doesn't know the call", async () => {
    const older = fakePm(() => ({
      kind: "error",
      error: { code: "MOD-1001", message: "PM doesn't know that call." },
    }));
    const connecting = connectWith(older.env);
    await older.settle();
    host = await connecting;
    await open();
    await act(() => older.settle());
    act(() => box().focus());
    expect(speak()).toBeNull();
  });
});
