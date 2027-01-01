// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DictationEvent } from "../lib/types";

const ipc = vi.hoisted(() => ({
  voiceInputOn: vi.fn(),
  onVoiceInputChanged: vi.fn(),
  onModsChanged: vi.fn(),
  startDictation: vi.fn(),
  retryDictation: vi.fn(),
  stopDictation: vi.fn(),
  dropDictation: vi.fn(),
  tidyDictation: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);

import { dictation, offerVoiceSettings } from "../lib/dictation/controller";
import { overlayShown } from "./calendar/useCalendarGesture";
import { DictationHost } from "./DictationHost";

/** What Rust sends, for the last one that began. */
let say: (event: DictationEvent) => void;
let changed: () => void;
let ids = 0;
/** Who turns it into words. */
let hears: { company: string | null; live: boolean; checked: boolean };

const rect = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  }) as DOMRect;

beforeEach(() => {
  ids = 0;
  hears = { company: null, live: true, checked: false };
  ipc.voiceInputOn.mockResolvedValue(true);
  ipc.onVoiceInputChanged.mockImplementation((f: () => void) => {
    changed = f;
    return Promise.resolve(() => {});
  });
  ipc.onModsChanged.mockResolvedValue(() => {});
  ipc.startDictation.mockImplementation((on: typeof say) => {
    say = (event) => act(() => on(event));
    return Promise.resolve({ id: ++ids, ...hears });
  });
  ipc.retryDictation.mockImplementation((_id: number, on: typeof say) => {
    say = (event) => act(() => on(event));
    return Promise.resolve({ id: ++ids, ...hears });
  });
  ipc.stopDictation.mockResolvedValue(undefined);
  ipc.dropDictation.mockResolvedValue(undefined);
  ipc.tidyDictation.mockResolvedValue(undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  document.elementsFromPoint = () => (document.activeElement ? [document.activeElement] : []);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.id === "small" ? rect(10, 100, 90, 36) : rect(10, 100, 400, 36);
  });
});
afterEach(() => {
  act(() => dictation.drop());
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const sent = vi.fn();
function Page() {
  const [text, setText] = useState("");
  return (
    <>
      <DictationHost />
      <input
        aria-label="Message"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && sent(text)}
      />
      <input aria-label="Other" />
      <input aria-label="Small" id="small" />
      <input aria-label="Key" type="password" />
      <button>Elsewhere</button>
    </>
  );
}

const box = (name = "Message") => screen.getByLabelText<HTMLInputElement>(name);
const go = async (name: string) => act(async () => box(name).focus());
const open = async () => {
  sent.mockClear();
  render(<Page />);
  await act(async () => {});
  await go("Message");
};
const mic = () => screen.queryByRole("button", { name: /^(Speak|Stop listening)$/ });
const key = (type: "keyDown" | "keyUp", init: KeyboardEventInit) =>
  act(async () => void fireEvent[type](document.activeElement!, init));
const SHORTCUT = { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true };
const begin = async () => {
  await act(async () => fireEvent.click(mic()!));
  say({ kind: "open" });
};

const drag = (el: Element, from: [number, number], to: [number, number]) =>
  act(async () => {
    el.setPointerCapture = () => {};
    const at = (type: string, [clientX, clientY]: [number, number]) =>
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }));
    at("pointerdown", from);
    at("pointermove", to);
    at("pointerup", to);
    at("pointermove", [0, 0]);
  });

describe("the sign", () => {
  const sign = () => screen.getByTitle("Drag to move this").parentElement!;
  const at = () => {
    const { left, right, top, bottom } = sign().parentElement!.style;
    return { left, right, top, bottom };
  };
  const NONE = { left: "", right: "", top: "", bottom: "" };

  it("can be dragged out of the way, and stays there for that box", async () => {
    await open();
    await begin();
    const beside = at();
    // jsdom's window is 1024 by 768, and the sign 400 by 36, at 10 and 100.
    await drag(sign(), [20, 110], [21, 111]);
    expect(at()).toEqual(beside);
    await drag(sign(), [20, 110], [120, 210]);
    expect(at()).toEqual({ ...NONE, left: "110px", top: "200px" });
    expect(document.activeElement).toBe(box());
    expect(ipc.dropDictation).not.toHaveBeenCalled();
    // Never out of the window, and from the side it is nearer to.
    await drag(sign(), [20, 110], [5000, 5000]);
    expect(at()).toEqual({ ...NONE, right: "8px", top: "724px" });
    await go("Other");
    await begin();
    expect(at()).toEqual(beside);
  });

  it("isn't dragged by its button", async () => {
    await open();
    await begin();
    const beside = at();
    await drag(screen.getByRole("button", { name: "Stop" }), [20, 110], [120, 210]);
    expect(at()).toEqual(beside);
  });
});

describe("the microphone on a text box", () => {
  it("is on the box the cursor is in, and on none without the Voice mod", async () => {
    await open();
    expect(mic()).not.toBeNull();
    await go("Small");
    expect(mic()).toBeNull();
    await go("Key");
    expect(mic()).toBeNull();
    await go("Other");
    expect(mic()).not.toBeNull();

    ipc.voiceInputOn.mockResolvedValue(false);
    await act(async () => changed());
    expect(mic()).toBeNull();
    await key("keyDown", SHORTCUT);
    expect(ipc.startDictation).not.toHaveBeenCalled();
  });

  it("writes what is said, says that PM listens, and sends nothing", async () => {
    await open();
    await begin();
    expect(screen.getByRole("status").textContent).toContain("Listening");
    expect(mic()!.getAttribute("aria-pressed")).toBe("true");
    say({ kind: "words", done: [], text: "Call the" });
    say({ kind: "words", done: [], text: "Call the bank" });
    expect(box().value).toBe("Call the bank");

    // Enter only stops, and the last words still come.
    await key("keyDown", { key: "Enter" });
    expect(sent).not.toHaveBeenCalled();
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    await key("keyDown", { key: "Enter" });
    expect(sent).not.toHaveBeenCalled();
    say({ kind: "words", done: ["Call the bank today."], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Call the bank today");
    expect(screen.getByRole("status").textContent).toBe("");
    await key("keyDown", { key: "Enter" });
    expect(sent).toHaveBeenCalledWith("Call the bank today");
  });

  it("keeps the cursor in the box through a press, and the page hears nothing of it", async () => {
    await open();
    const heard = vi.fn();
    document.addEventListener("mousedown", heard);
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => void mic()!.dispatchEvent(press));
    document.removeEventListener("mousedown", heard);
    expect(press.defaultPrevented).toBe(true);
    expect(heard).not.toHaveBeenCalled();
  });

  it("begins and stops by the shortcut, and by holding it", async () => {
    await open();
    const up = { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true };
    await key("keyDown", SHORTCUT);
    await key("keyUp", up);
    await key("keyUp", { key: "Control" });
    expect(ipc.startDictation).toHaveBeenCalledTimes(1);
    expect(ipc.stopDictation).not.toHaveBeenCalled();
    await key("keyDown", SHORTCUT);
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    await key("keyUp", up);
    say({ kind: "over", why: null, again: null });

    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    await key("keyDown", SHORTCUT);
    await key("keyDown", { ...SHORTCUT, repeat: true });
    now.mockReturnValue(1600);
    await key("keyUp", { key: "Shift", ctrlKey: true });
    expect(ipc.stopDictation).toHaveBeenLastCalledWith(2);
    expect(ipc.startDictation).toHaveBeenCalledTimes(2);
  });

  it("doesn't type the shortcut's letter when Ctrl is let go first", async () => {
    await open();
    await key("keyDown", SHORTCUT);
    say({ kind: "open" });
    const again = new KeyboardEvent("keydown", {
      key: "D",
      code: "KeyD",
      shiftKey: true,
      // As WebKit on Linux has it: a press that goes on isn't told from a new one.
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    act(() => void box().dispatchEvent(again));
    expect(again.defaultPrevented).toBe(true);
    expect(ipc.dropDictation).not.toHaveBeenCalled();
    // Let go and pressed again, it is a letter like any other.
    await key("keyUp", { key: "D", code: "KeyD" });
    await key("keyDown", { key: "d", code: "KeyD" });
    expect(ipc.dropDictation).toHaveBeenCalled();
  });

  it("takes a second press on a Mac, which doesn't say that the letter was let go", async () => {
    await open();
    const cmd = { key: "d", code: "KeyD", metaKey: true, shiftKey: true };
    await key("keyDown", cmd);
    await key("keyDown", { ...cmd, repeat: true });
    expect(ipc.stopDictation).not.toHaveBeenCalled();
    await key("keyDown", cmd);
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    say({ kind: "over", why: null, again: null });
    await key("keyUp", { key: "Meta" });
    const typed = new KeyboardEvent("keydown", { key: "d", code: "KeyD", cancelable: true });
    act(() => void window.dispatchEvent(typed));
    expect(typed.defaultPrevented).toBe(false);
  });

  it.each<[string, () => unknown]>([
    ["typing", () => key("keyDown", { key: "x" })],
    [
      "a press somewhere else",
      () => act(async () => fireEvent.pointerDown(screen.getByText("Elsewhere"))),
    ],
    ["writing in another script", () => act(async () => fireEvent.compositionStart(box()))],
    [
      "going to another box",
      async () => {
        await go("Other");
        await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
      },
    ],
  ])("ends at once by %s, and what comes later is left out", async (_, what) => {
    await open();
    await begin();
    say({ kind: "words", done: [], text: "one" });
    await what();
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    say({ kind: "words", done: ["one two"], text: "" });
    expect(box().value).toBe("one");
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("goes on through keys that write nothing", async () => {
    await open();
    await begin();
    for (const name of ["Shift", "Control", "CapsLock"]) await key("keyDown", { key: name });
    expect(ipc.dropDictation).not.toHaveBeenCalled();
    expect(ipc.stopDictation).not.toHaveBeenCalled();
  });

  it("stops when PM is no longer in front, but not for the system's own question", async () => {
    vi.useFakeTimers();
    await open();
    await begin();
    const away = () =>
      act(async () => {
        fireEvent.blur(window);
        await vi.advanceTimersByTimeAsync(5);
      });
    vi.mocked(document.hasFocus).mockReturnValue(false);
    await away();
    expect(ipc.stopDictation).not.toHaveBeenCalled();
    say({ kind: "level", level: 0.3 });
    await away();
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
  });

  it("doesn't listen behind another window, when the first sound comes there", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await open();
    await begin();
    const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    vi.mocked(document.hasFocus).mockReturnValue(false);
    await act(async () => void fireEvent.blur(window));
    await later(5);
    say({ kind: "level", level: 0.3 });
    // The way back from the system's question takes a moment.
    await later(500);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    say({ kind: "level", level: 0.3 });
    vi.mocked(document.hasFocus).mockReturnValue(false);
    say({ kind: "level", level: 0.3 });
    await later(700);
    say({ kind: "level", level: 0 });
    expect(ipc.stopDictation).not.toHaveBeenCalled();
    await later(400);
    say({ kind: "level", level: 0 });
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
  });

  it("closes the microphone when the box is taken off the page", async () => {
    await open();
    await begin();
    // As WebKit does it: no blur and no focusout.
    const gone = box();
    Object.defineProperty(gone, "isConnected", { value: false });
    say({ kind: "level", level: 0 });
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
  });

  it("isn't a popover for the Calendar, which takes no press while one is open", async () => {
    await open();
    await begin();
    expect(document.querySelector("[data-dictation-host]")).not.toBeNull();
    expect(overlayShown(false)).toBe(false);
  });

  it("stops one that was ended before it had begun", async () => {
    await open();
    let answer: (begun: { id: number } & typeof hears) => void = () => {};
    ipc.startDictation.mockImplementation(() => new Promise((r) => (answer = r)));
    await act(async () => fireEvent.click(mic()!));
    await act(async () => fireEvent.click(mic()!));
    expect(ipc.stopDictation).not.toHaveBeenCalled();
    await act(async () => answer({ id: 7, ...hears }));
    expect(ipc.stopDictation).toHaveBeenCalledWith(7);
  });

  it("says why it ended, with the way to the model", async () => {
    await open();
    const settings = vi.fn();
    const back = offerVoiceSettings(settings);
    ipc.startDictation.mockRejectedValue("The speech model isn't on this computer.");
    await act(async () => fireEvent.click(mic()!));
    expect(screen.getByText("The speech model isn't on this computer.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Voice settings" }));
    expect(settings).toHaveBeenCalled();
    expect(screen.queryByText("The speech model isn't on this computer.")).toBeNull();
    back();
  });

  it("says that nothing comes from the microphone, until something does", async () => {
    await open();
    await begin();
    say({ kind: "nothing", hint: "PM hears nothing." });
    expect(screen.getAllByText(/PM hears nothing\./).length).toBeGreaterThan(0);
    say({ kind: "level", level: 0.2 });
    expect(screen.queryByText(/PM hears nothing\./)).toBeNull();
  });

  it("says so on screen, also when the box has been scrolled away", async () => {
    await open();
    await begin();
    const sign = () => screen.getByText("Listening", { selector: "span span" }).closest("div")!;
    const at = (top: number) => {
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
        rect(10, top, 400, 36),
      );
      say({ kind: "level", level: 0.1 });
    };
    at(window.innerHeight + 500);
    expect(sign().style.bottom).toBe("8px");
    at(-500);
    expect(sign().style.top).toBe("8px");
  });

  it("says who hears it for as long as it leaves this computer", async () => {
    hears = { company: "OpenAI", live: true, checked: false };
    await open();
    await begin();
    expect(screen.getAllByText("Listening, through OpenAI").length).toBeGreaterThan(0);
  });
});

describe("words that come only after the end", () => {
  const speak = async () => {
    hears = { company: "OpenRouter", live: false, checked: false };
    await open();
    await begin();
    say({ kind: "level", level: 0.5 });
  };

  it("go into the box after Stop", async () => {
    await speak();
    expect(screen.getAllByText(/The words come when you stop/).length).toBeGreaterThan(0);
    await key("keyDown", { key: "Enter" });
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    expect(sent).not.toHaveBeenCalled();
    expect(screen.getAllByText("OpenRouter is writing it down…").length).toBeGreaterThan(0);
    say({ kind: "words", done: ["Call the bank"], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Call the bank");
  });

  it("come after what the user typed in the meantime", async () => {
    await speak();
    await key("keyDown", { key: "x" });
    expect(ipc.dropDictation).not.toHaveBeenCalled();
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    fireEvent.change(box(), { target: { value: "Today" } });
    box().setSelectionRange(5, 5);
    say({ kind: "words", done: ["call the bank"], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Today call the bank");
  });

  it("are kept to copy when the user is in another box", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await speak();
    await go("Other");
    await act(async () => new Promise((r) => setTimeout(r, 5)));
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    say({ kind: "words", done: ["call the bank"], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("");
    expect(box("Other").value).toBe("");
    expect(screen.getByText("call the bank")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith("call the bank");
    expect(screen.queryByText("call the bank")).toBeNull();
  });

  it("leave the other box's keys alone while they are on their way", async () => {
    await speak();
    await key("keyDown", { key: "Enter" });
    box("Other").focus();
    fireEvent.keyDown(box("Other"), { key: "Enter" });
    fireEvent.keyDown(box("Other"), { key: "Escape" });
    say({ kind: "words", done: ["call the bank"], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box("Other").value).toBe("");
    expect(screen.getByText("call the bank")).toBeTruthy();
  });

  it("write over nothing that was selected in the meantime", async () => {
    await speak();
    await key("keyDown", { key: "x" });
    fireEvent.change(box(), { target: { value: "Today" } });
    box().setSelectionRange(0, 5);
    say({ kind: "words", done: ["call the bank"], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Today call the bank");
  });

  it("wait beside the ones that came before until they are copied", async () => {
    const lose = async (words: string) => {
      await go("Other");
      await act(async () => new Promise((r) => setTimeout(r, 5)));
      say({ kind: "words", done: [words], text: "" });
      say({ kind: "over", why: null, again: null });
    };
    await speak();
    await lose("call the bank");
    await go("Message");
    await begin();
    say({ kind: "level", level: 0.5 });
    expect(screen.getByText("call the bank")).toBeTruthy();
    await lose("and eat");
    expect(screen.getByText(/call the bank\s+and eat/)).toBeTruthy();
  });

  it("can be tried again when the company couldn't be reached", async () => {
    await speak();
    await key("keyDown", { key: "Enter" });
    say({ kind: "over", why: "PM couldn't reach OpenRouter.", again: 1 });
    expect(screen.getByText("PM couldn't reach OpenRouter.")).toBeTruthy();
    // It stays while the user looks at something else.
    await go("Other");
    await go("Message");
    const again = () => screen.getByRole("button", { name: "Try again" });
    await act(async () => fireEvent.click(again()));
    expect(ipc.retryDictation).toHaveBeenCalledWith(1, expect.any(Function));
    expect(screen.queryByText("PM couldn't reach OpenRouter.")).toBeNull();
    say({ kind: "over", why: "Still no way out.", again: 2 });
    await act(async () => fireEvent.click(again()));
    expect(ipc.retryDictation).toHaveBeenLastCalledWith(2, expect.any(Function));
    say({ kind: "words", done: ["Call the bank"], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Call the bank");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("are forgotten when the user doesn't want them", async () => {
    await speak();
    await key("keyDown", { key: "Enter" });
    say({ kind: "over", why: "PM couldn't reach OpenRouter.", again: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    expect(screen.queryByText("PM couldn't reach OpenRouter.")).toBeNull();
  });

  it("are saved by a box that saves when it is left, though they come after that", async () => {
    await open();
    const saved: string[] = [];
    box().addEventListener("focusout", () => saved.push(box().value));
    await begin();
    say({ kind: "level", level: 0.5 });
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await act(async () => dictation.stop());
    say({ kind: "words", done: ["Buy milk."], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(saved).toEqual(["Buy milk"]);

    // In front, the box is left when the user leaves it.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    await begin();
    await act(async () => dictation.stop());
    say({ kind: "words", done: ["And eggs."], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(saved).toHaveLength(1);
  });

  it("are shown, and what went wrong, when the box is in a page that is gone", async () => {
    await open();
    hears = { company: "OpenRouter", live: false, checked: false };
    box().blur();
    const late = dictation.late(9, "OpenRouter");
    act(() => late.begin());
    expect(screen.getAllByText("OpenRouter is writing it down…")).toHaveLength(2);
    // Nothing new begins until they are there.
    await go("Other");
    expect(mic()).toBeNull();
    act(() => late.hear({ kind: "over", why: "No connection.", again: 9 }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(ipc.retryDictation).toHaveBeenCalledWith(9, expect.any(Function));
    say({ kind: "words", done: ["Buy milk."], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(screen.getByText("Buy milk.")).toBeTruthy();
    expect(box("Other").value).toBe("");
    expect(mic()).not.toBeNull();
  });

  it("aren't asked for when nothing was said", async () => {
    hears = { company: "OpenRouter", live: false, checked: false };
    await open();
    await begin();
    await key("keyDown", { key: "x" });
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
  });
});

describe("tidying up what was said", () => {
  const speak = async (sent_to: string | null = null) => {
    await open();
    await begin();
    say({ kind: "level", level: 0.5 });
    await key("keyDown", { key: "Escape" });
    say({ kind: "words", done: ["um call the the bank"], text: "" });
    expect(box().value).toBe("um call the the bank");
    say({ kind: "tidying", sent_to });
  };
  const pressed = (name: string) =>
    act(async () => void fireEvent.click(screen.getByRole("button", { name })));
  const back = () => screen.queryByRole("button", { name: "Back to what I said" });

  it("puts the clean text in its place, with the way back", async () => {
    await speak();
    expect(screen.getAllByText("Tidying up…").length).toBeGreaterThan(0);
    // Enter would send what the user doesn't want any more.
    await key("keyDown", { key: "Enter" });
    expect(sent).not.toHaveBeenCalled();
    expect(ipc.stopDictation).toHaveBeenCalledTimes(1);
    say({ kind: "tidied", text: "Call the bank" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Call the bank");
    await pressed("Back to what I said");
    expect(box().value).toBe("um call the the bank");
    expect(back()).toBeNull();
  });

  it("says who reads the words for it, when that isn't this computer", async () => {
    await speak("Anthropic");
    expect(screen.getAllByText("Tidying up, through Anthropic…").length).toBeGreaterThan(0);
    // Only now may Rust send them there.
    expect(ipc.tidyDictation.mock.calls).toEqual([[1]]);
  });

  it("sends the words nowhere when the user has gone on before they were there", async () => {
    hears = { company: "OpenRouter", live: false, checked: false };
    await open();
    await begin();
    say({ kind: "level", level: 0.5 });
    await key("keyDown", { key: "x" });
    say({ kind: "words", done: ["um call the the bank"], text: "" });
    say({ kind: "tidying", sent_to: "Anthropic" });
    expect(ipc.tidyDictation).not.toHaveBeenCalled();
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    expect(box().value).toBe("um call the the bank");
  });

  it("types nothing into the box the user is in by now", async () => {
    await speak();
    box("Other").value = "A title";
    fireEvent.change(box(), { target: { value: "um call the the bankers" } });
    box().setSelectionRange(20, 20);
    await go("Other");
    await act(async () => {});
    box("Other").select();
    say({ kind: "over", why: null, again: null });
    expect(box("Other").value).toBe("A title");
    expect(box().value).toBe("um call the the bankers");
  });

  it("asks nobody while the cursor is in another box", async () => {
    await open();
    await begin();
    say({ kind: "level", level: 0.5 });
    await key("keyDown", { key: "Escape" });
    say({ kind: "words", done: ["um call the the bank"], text: "" });
    // Without a word to the page, as a box that takes the cursor by itself.
    const other = box("Other");
    vi.spyOn(document, "activeElement", "get").mockReturnValue(other);
    say({ kind: "tidying", sent_to: "Anthropic" });
    expect(ipc.tidyDictation).not.toHaveBeenCalled();
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
  });

  it("says nothing when there was nothing to tidy up", async () => {
    await speak();
    say({ kind: "tidied", text: "um call the the bank" });
    say({ kind: "over", why: null, again: null });
    expect(back()).toBeNull();
    expect(screen.queryByText(/Tidied up/)).toBeNull();
  });

  it("goes back with Ctrl+Z, whatever that does in the box, until something else is typed", async () => {
    await speak();
    say({ kind: "tidied", text: "Call the bank" });
    say({ kind: "over", why: null, again: null });
    expect(back()!.title).toContain("Ctrl+Z");
    expect(screen.getByText("Tidied up. Ctrl+Z brings back what you said.")).toBeTruthy();
    // The page around the box may have an undo of its own.
    const undo = vi.fn((e: Event) => e.defaultPrevented);
    window.addEventListener("keydown", undo);
    const typed = "Call the bank today";
    fireEvent.input(box(), { target: { value: typed } });
    await key("keyDown", { key: "z", code: "KeyZ", ctrlKey: true });
    expect([box().value, undo.mock.calls.length]).toEqual([typed, 1]);
    fireEvent.input(box(), { target: { value: "Call the bank" } });
    await key("keyDown", { key: "z", code: "KeyZ", ctrlKey: true });
    expect([box().value, undo.mock.calls.length]).toEqual(["um call the the bank", 1]);
    expect(back()).toBeNull();
    window.removeEventListener("keydown", undo);
  });

  it("knows when the box's own undo was used", async () => {
    await speak();
    say({ kind: "tidied", text: "Call the bank" });
    say({ kind: "over", why: null, again: null });
    fireEvent.input(box(), { target: { value: "um call the the bank" } });
    expect(back()).toBeNull();
  });

  it.each<[string, () => unknown]>([
    ["typing on", () => key("keyDown", { key: "x" })],
    ["Escape", () => key("keyDown", { key: "Escape" })],
    ["the button", () => pressed("Leave as spoken")],
  ])("is over by %s, and the words stay as they were spoken", async (_, what) => {
    await speak();
    await what();
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    say({ kind: "tidied", text: "Call the bank" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("um call the the bank");
    expect(back()).toBeNull();
  });

  it("doesn't keep the user from speaking again", async () => {
    await speak();
    await key("keyUp", { key: "D", code: "KeyD" });
    await key("keyDown", SHORTCUT);
    expect(ipc.dropDictation).toHaveBeenCalledWith(1);
    expect(ipc.startDictation).toHaveBeenCalledTimes(2);
  });

  it("shows what was said when the box has something else by then", async () => {
    await speak();
    say({ kind: "tidied", text: "Call the bank" });
    say({ kind: "over", why: null, again: null });
    fireEvent.change(box(), { target: { value: "Call Ann" } });
    await pressed("Back to what I said");
    expect(box().value).toBe("Call Ann");
    expect(screen.getByText("um call the the bank")).toBeTruthy();
  });

  it("goes away with Enter, with another box, and when the user keeps it", async () => {
    for (const away of [
      () => key("keyDown", { key: "Enter" }),
      () => go("Other"),
      () => pressed("Keep"),
    ]) {
      await speak();
      say({ kind: "tidied", text: "Call the bank" });
      say({ kind: "over", why: null, again: null });
      expect(back()).not.toBeNull();
      await away();
      expect(back()).toBeNull();
      cleanup();
      ids = 0;
    }
  });

  it("says why it couldn't, and leaves the words", async () => {
    await speak();
    say({
      kind: "over",
      why: "PM couldn't tidy that up, so it stays as you said it.",
      again: null,
    });
    expect(box().value).toBe("um call the the bank");
    expect(screen.getByText(/couldn't tidy that up/)).toBeTruthy();
  });
});

describe("what sounds like somebody else", () => {
  const others = () => screen.queryByText("Left out, because it didn’t sound like you");
  const pressed = (name: string) =>
    act(async () => void fireEvent.click(screen.getByRole("button", { name })));
  beforeEach(() => void (hears.checked = true));

  it("is shown beside the page, and goes in where the words are when it was the user", async () => {
    await open();
    await begin();
    say({ kind: "words", done: ["Call the bank."], text: "" });
    say({ kind: "saying", text: "on" });
    say({ kind: "another", text: "On Friday." });
    say({ kind: "saying", text: "" });
    expect(box().value).toBe("Call the bank");
    expect(screen.getByText("On Friday.")).toBeTruthy();
    say({ kind: "saying", text: "then" });
    await pressed("That was me");
    expect(box().value).toBe("Call the bank. On Friday");
    expect(others()).toBeNull();
    say({ kind: "words", done: ["Then the dentist."], text: "" });
    expect(box().value).toBe("Call the bank. On Friday. Then the dentist");
    // A clean text of what Rust has would take it away again.
    await key("keyDown", { key: "Escape" });
    say({ kind: "tidying", sent_to: null });
    expect(ipc.tidyDictation).not.toHaveBeenCalled();
    expect(box().value).toBe("Call the bank. On Friday. Then the dentist");
  });

  it("isn't in the box before PM knows whose voice it is, and takes the place of nothing there", async () => {
    await open();
    fireEvent.change(box(), { target: { value: "Call Ann" } });
    box().setSelectionRange(5, 8);
    await begin();
    say({ kind: "saying", text: "turn that" });
    expect(screen.getByText("turn that")).toBeTruthy();
    expect(box().value).toBe("Call Ann");
    say({ kind: "another", text: "Turn that down!" });
    say({ kind: "saying", text: "" });
    expect(screen.queryByText("turn that")).toBeNull();
    await key("keyDown", { key: "Escape" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("Call Ann");
    expect([box().selectionStart, box().selectionEnd]).toEqual([5, 8]);
  });

  it("still takes what the user was saying when they went on by hand", async () => {
    await open();
    await begin();
    say({ kind: "saying", text: "buy" });
    await key("keyDown", { key: "x" });
    expect(ipc.stopDictation).toHaveBeenCalledWith(1);
    fireEvent.change(box(), { target: { value: "x" } });
    say({ kind: "words", done: ["Buy milk."], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(box().value).toBe("x Buy milk");

    // With nothing being said there is nothing to wait for.
    await begin();
    await key("keyDown", { key: "x" });
    expect(ipc.dropDictation).toHaveBeenCalledWith(2);

    // And when its box is gone, or another one's turn, it is there to copy.
    await begin();
    say({ kind: "saying", text: "and" });
    await go("Other");
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    say({ kind: "words", done: ["And eggs."], text: "" });
    say({ kind: "over", why: null, again: null });
    expect(screen.getByText("What you said")).toBeTruthy();
    expect(screen.getByText("And eggs.")).toBeTruthy();
  });

  it("is shown as not checked when it broke off before that", async () => {
    await open();
    await begin();
    say({ kind: "saying", text: "buy milk" });
    say({ kind: "over", why: "PM couldn't check whose voice it is.", again: null });
    expect(screen.getByText("Left out, because PM couldn’t check whose voice it is")).toBeTruthy();
    expect(box().value).toBe("");
    await pressed("That was me");
    expect(box().value).toBe("buy milk");
  });

  it("goes back into the box from the keyboard too", async () => {
    await open();
    await begin();
    say({ kind: "another", text: "Buy milk." });
    await key("keyDown", { key: "Escape" });
    say({ kind: "over", why: null, again: null });
    const button = screen.getByRole("button", { name: "That was me" });
    expect(button.tabIndex).toBe(0);
    await act(async () => button.focus());
    await pressed("That was me");
    expect(box().value).toBe("Buy milk");
    expect(document.activeElement).toBe(box());
  });

  it("can still go in after the end, and stays out when it was somebody else", async () => {
    await open();
    await begin();
    say({ kind: "words", done: ["Call the bank."], text: "" });
    say({ kind: "another", text: "Turn that down!" });
    await key("keyDown", { key: "Escape" });
    say({ kind: "over", why: null, again: null });
    expect(others()).toBeTruthy();
    await pressed("That was me");
    expect(box().value).toBe("Call the bank Turn that down!");
    await begin();
    say({ kind: "another", text: "And the radio." });
    await pressed("Dismiss");
    expect(others()).toBeNull();
    expect(box().value).not.toContain("radio");
  });

  it("is there to copy when the cursor is in no box any more", async () => {
    await open();
    await begin();
    say({ kind: "another", text: "Buy milk." });
    await key("keyDown", { key: "Escape" });
    say({ kind: "over", why: null, again: null });
    await act(async () => box().blur());
    await pressed("That was me");
    expect(screen.getByText("What you said")).toBeTruthy();
    expect(screen.getByText("Buy milk.")).toBeTruthy();
    expect(box().value).toBe("");
  });

  it("goes when the user speaks again", async () => {
    await open();
    await begin();
    say({ kind: "another", text: "Buy milk." });
    await key("keyDown", { key: "Escape" });
    say({ kind: "over", why: null, again: null });
    await begin();
    expect(others()).toBeNull();
  });
});
