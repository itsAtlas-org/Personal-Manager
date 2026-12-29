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
const marks = () => document.querySelectorAll(".pm-press").length;
const light = () => document.querySelector<HTMLElement>(".pm-glow")!;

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
    document.querySelector(".pm-press")!.dispatchEvent(new Event("animationend"));
    expect(marks()).toBe(0);
  });

  it("lights the panel under the pointer, and nothing else", () => {
    point("pointermove", document.querySelector("p")!);
    expect(light().hidden).toBe(false);
    point("pointermove", document.body);
    expect(light().hidden).toBe(true);
    // A click may have taken the panel away, with the pointer lying still.
    point("pointermove", document.querySelector("p")!);
    point("click", document.querySelector("p")!);
    expect(light().hidden).toBe(true);
  });

  it("lays the light over the panel once, and only shifts it as the pointer moves", () => {
    const p = document.querySelector("p")!;
    const card = document.querySelector<HTMLElement>(".pm-card")!;
    const spot = () => document.querySelector<HTMLElement>(".pm-glow-spot")!.style.transform;
    let left = 10;
    card.getBoundingClientRect = () => ({ left, top: 5, width: 200, height: 100 }) as DOMRect;
    point("pointermove", p);
    expect(light().style.left).toBe("10px");
    expect(spot()).toBe("translate3d(20px, 15px, 0px)");
    const written = vi.spyOn(window, "getComputedStyle");
    point("pointermove", p, { clientX: 50 });
    expect(spot()).toBe("translate3d(40px, 15px, 0px)");
    expect(written).not.toHaveBeenCalled();
    // The panel moved under it (a scroll, a new size), or the pointer left and came back.
    left = 30;
    point("pointermove", p);
    expect(light().style.left).toBe("30px");
    point("pointermove", document.body);
    point("pointermove", p);
    expect(written).toHaveBeenCalledTimes(2);
    expect(light().hidden).toBe(false);
  });

  it("draws nothing with motion on Calm or Off, or when the computer asks for less", () => {
    const go = document.querySelector("button")!;
    const nothing = () => {
      point("pointerdown", go);
      point("pointermove", go);
      expect(marks()).toBe(0);
      expect(light().hidden).toBe(true);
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
    expect(light().hidden).toBe(false);
    root.style.setProperty("--pm-ripples", "on");
    point("pointerdown", go);
    expect(marks()).toBe(1);
  });

  it("is out of a screen reader's way, and leaves with its window", () => {
    expect(light().getAttribute("aria-hidden")).toBe("true");
    stop();
    expect(document.querySelector(".pm-glow")).toBeNull();
    point("pointerdown", document.querySelector("button")!);
    expect(marks()).toBe(0);
  });
});
