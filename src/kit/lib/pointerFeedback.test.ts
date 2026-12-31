// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pointerFeedback } from "./pointerFeedback";

const root = document.documentElement;
let stop: () => void;
let less = false;

/** jsdom has no PointerEvent of its own in every version; a MouseEvent carries what is read here. */
function point(type: string, on: Element, more: object = {}) {
  const e = new MouseEvent(type, { bubbles: true, clientX: 30, clientY: 20, ...more });
  Object.defineProperty(e, "pointerType", { value: "mouse" });
  on.dispatchEvent(e);
}
/** The marks being drawn now. Those that lie ready for the next press don't show. */
const marks = () => document.querySelectorAll(".pm-press[data-go]").length;
const light = () => document.querySelector<HTMLElement>(".pm-glow")!;
const lit = () => light().dataset.lit !== undefined;

beforeEach(() => {
  less = false;
  root.dataset.motion = "full";
  window.matchMedia = ((q: string) => ({ matches: less, media: q })) as never;
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => (f(0), 0));
  document.body.innerHTML = `<div class="pm-card"><button>Go</button><button disabled>No</button><p>Text</p></div><div inert><button id="in">In</button></div>`;
  stop = pointerFeedback(window);
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  delete root.dataset.motion;
  delete root.dataset.reducedMotion;
  root.style.removeProperty("--pm-ripples");
});

describe("pointer feedback", () => {
  it("marks a press on a control, and only there", () => {
    const [go, no] = document.querySelectorAll("button");
    point("pointerdown", go);
    expect(marks()).toBe(1);
    point("pointerdown", no);
    point("pointerdown", document.querySelector("p")!);
    point("pointerdown", document.querySelector("#in")!);
    point("pointerdown", go, { button: 2 });
    expect(marks()).toBe(1);
    document.querySelector(".pm-press[data-go]")!.dispatchEvent(new Event("animationend"));
    expect(marks()).toBe(0);
  });

  it("keeps the marks it has made for the next presses", () => {
    const go = document.querySelector("button")!;
    for (let i = 0; i < 7; i++) point("pointerdown", go, { clientX: i });
    expect(document.querySelectorAll(".pm-press")).toHaveLength(3);
    expect(marks()).toBe(3);
    const at = [...document.querySelectorAll<HTMLElement>(".pm-press")].map(
      (m) => m.style.translate,
    );
    expect(at.sort()).toEqual(["4px 20px", "5px 20px", "6px 20px"]);
  });

  it("stays lit as the pointer leaves one word for the next, and goes out as it leaves the page", () => {
    const p = document.querySelector("p")!;
    point("pointermove", p);
    p.dispatchEvent(new MouseEvent("pointerleave", { bubbles: false }));
    expect(lit()).toBe(true);
    root.dispatchEvent(new MouseEvent("pointerleave", { bubbles: false }));
    expect(lit()).toBe(false);
    // Out of sight, but never off the page: taking it away has the page under it drawn again.
    expect(light().hidden).toBe(false);
  });

  it("lights the panel under the pointer, and nothing else", () => {
    point("pointermove", document.querySelector("p")!);
    expect(lit()).toBe(true);
    point("pointermove", document.body);
    expect(lit()).toBe(false);
    // A click may have taken the panel away, with the pointer lying still.
    point("pointermove", document.querySelector("p")!);
    point("click", document.querySelector("p")!);
    expect(lit()).toBe(false);
  });

  it("lays the light over the panel once, and only shifts it as the pointer moves", () => {
    const p = document.querySelector("p")!;
    const card = document.querySelector<HTMLElement>(".pm-card")!;
    const spot = () => document.querySelector<HTMLElement>(".pm-glow-spot")!.style.transform;
    let left = 10;
    card.getBoundingClientRect = () => ({ left, top: 5, width: 200, height: 100 }) as DOMRect;
    point("pointermove", p);
    expect(light().style.transform).toBe("translate3d(10px, 5px, 0px)");
    expect(light().style.width).toBe("200px");
    expect(spot()).toBe("translate3d(20px, 15px, 0px)");
    const written = vi.spyOn(window, "getComputedStyle");
    point("pointermove", p, { clientX: 50 });
    expect(spot()).toBe("translate3d(40px, 15px, 0px)");
    expect(written).not.toHaveBeenCalled();
    // The panel moved under it, as a row does that lifts: a shift too, and nothing is laid out for it.
    left = 30;
    const width = vi.spyOn(light().style, "width", "set");
    point("pointermove", p);
    expect(light().style.transform).toBe("translate3d(30px, 5px, 0px)");
    expect(width).not.toHaveBeenCalled();
    point("pointermove", document.body);
    point("pointermove", p);
    expect(written).toHaveBeenCalledTimes(1);
    expect(lit()).toBe(true);
  });

  it("draws nothing with motion on Calm or Off, or when the computer asks for less", () => {
    const go = document.querySelector("button")!;
    const nothing = () => {
      point("pointerdown", go);
      point("pointermove", go);
      expect(marks()).toBe(0);
      expect(lit()).toBe(false);
    };
    root.dataset.motion = "calm";
    nothing();
    root.dataset.motion = "off";
    nothing();
    root.dataset.motion = "full";
    less = true;
    nothing();
  });

  it("leaves the mark out where ripples are switched off, and keeps the light", () => {
    const go = document.querySelector("button")!;
    root.style.setProperty("--pm-ripples", "off");
    point("pointerdown", go);
    expect(marks()).toBe(0);
    point("pointermove", go);
    expect(lit()).toBe(true);
    root.style.setProperty("--pm-ripples", "on");
    point("pointerdown", go);
    expect(marks()).toBe(1);
  });

  it("is out of a screen reader's way, and leaves with its window", () => {
    point("pointerdown", document.querySelector("button")!);
    expect(document.querySelector(".pm-press")!.getAttribute("aria-hidden")).toBe("true");
    expect(light().getAttribute("aria-hidden")).toBe("true");
    stop();
    expect(document.querySelector(".pm-glow, .pm-press")).toBeNull();
    point("pointerdown", document.querySelector("button")!);
    expect(marks()).toBe(0);
  });
});
