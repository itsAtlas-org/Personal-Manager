// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the pointer leaves on the page: a soft light that follows it across the panel it is over, and a
// small mark where a control was pressed. Each look draws both in its own manner (looks.css, "Motion"); this
// file only says where. The computer's own pointer is never replaced, nothing here takes a click, and
// nothing is drawn unless the person has motion on Full and their computer doesn't ask for less. The mark
// has a switch of its own besides (Settings, Look, "Click ripples").

/** What the light falls on: the things a look draws as raised. */
const LIT =
  ".pm-card, .pm-nav, .pm-proj-li, .pm-set-item, .setup-choice, .setup-link, .setup-panel, .pm-pin-card, .pm-story";
/** What answers a press. */
const PRESSED =
  "button, a[href], summary, select, label, [role=button], [role=radio], [role=tab], [role=menuitem], [role=option], [role=switch], input[type=checkbox], input[type=radio]";
/** How many marks can be on the page at once: a fourth quick press takes the first one's place. */
const MARKS = 3;

const lively = (win: Window): boolean => {
  const root = win.document.documentElement;
  return (
    root.dataset.motion === "full" &&
    root.dataset.reducedMotion !== "on" &&
    !win.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
};

/** The person's own switch for the mark. Without it (a mod in an older PM) the mark is drawn. */
const ripples = (win: Window): boolean =>
  win.document.documentElement.style.getPropertyValue("--pm-ripples") !== "off";

const usable = (el: Element | null): el is HTMLElement =>
  el !== null && !el.matches(":disabled, [aria-disabled=true]") && el.closest("[inert]") === null;

/** Draws both in `win`, until the function it returns is called. */
export function pointerFeedback(win: Window & typeof globalThis): () => void {
  const doc = win.document;
  const light = doc.createElement("div");
  light.className = "pm-glow";
  light.setAttribute("aria-hidden", "true");
  const spot = doc.createElement("div");
  spot.className = "pm-glow-spot";
  light.append(spot);
  doc.body.append(light);

  let frame = 0;
  let last: PointerEvent | null = null;
  /** The panel the light is laid over now, and the size it has there. */
  let on: HTMLElement | null = null;
  let size = "";
  const dim = () => {
    last = null;
    on = null;
    // Faded out, never taken off the page: without its layer the page below would be drawn again, and so
    // would the light when it comes back (looks.css).
    delete light.dataset.lit;
  };
  const draw = () => {
    frame = 0;
    if (!last) return;
    const over = last.target instanceof win.Element ? last.target.closest<HTMLElement>(LIT) : null;
    if (over === null || (over !== on && (!usable(over) || !lively(win)))) {
      on = null;
      delete light.dataset.lit;
      return;
    }
    const box = over.getBoundingClientRect();
    // A new size is a new layout, so it is only written when it is one. Everything else, a panel that moves
    // and the pointer within it, is a shift of a finished picture, which costs next to nothing.
    const now = `${box.width} ${box.height}`;
    if (now !== size) {
      light.style.width = `${box.width}px`;
      light.style.height = `${box.height}px`;
      size = now;
    }
    if (over !== on) {
      const { borderRadius } = win.getComputedStyle(over);
      if (light.style.borderRadius !== borderRadius) light.style.borderRadius = borderRadius;
      on = over;
    }
    light.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`;
    spot.style.transform = `translate3d(${last.clientX - box.left}px, ${last.clientY - box.top}px, 0)`;
    light.dataset.lit = "";
  };
  const onMove = (e: PointerEvent) => {
    // A finger has no hover, and a drag has its own feedback.
    if (e.pointerType === "touch" || e.buttons !== 0) return dim();
    last = e;
    if (!frame) frame = win.requestAnimationFrame(draw);
  };
  // The marks are made at the first press and stay on the page, unseen, for the next ones. One made for each
  // press made the engine draw a good part of the page again, twice, just as the button answered.
  const marks: HTMLElement[] = [];
  let turn = 0;
  const nextMark = (): HTMLElement => {
    while (marks.length < MARKS) {
      const mark = doc.createElement("span");
      mark.className = "pm-press";
      mark.setAttribute("aria-hidden", "true");
      mark.addEventListener("animationend", () => delete mark.dataset.go);
      marks.push(mark);
      doc.body.append(mark);
    }
    turn = (turn + 1) % MARKS;
    return marks[turn];
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !(e.target instanceof win.Element)) return;
    if (!usable(e.target.closest(PRESSED)) || !lively(win) || !ripples(win)) return;
    const mark = nextMark();
    if (mark.dataset.go !== undefined) {
      delete mark.dataset.go;
      void mark.offsetWidth; // Without a look at it in between, the animation would not begin again.
    }
    mark.style.translate = `${e.clientX}px ${e.clientY}px`;
    mark.dataset.go = "";
  };

  const quiet = { passive: true, capture: true } as const;
  doc.addEventListener("pointermove", onMove, quiet);
  doc.addEventListener("pointerdown", onDown, quiet);
  doc.addEventListener("scroll", dim, quiet);
  // A click may take the panel away or give it another look: the next move lights what is there then.
  doc.addEventListener("click", dim, quiet);
  // Not in the capture phase: that also hears the pointer leave every single thing inside the page, and the
  // light went out and came back at each word it crossed.
  doc.documentElement.addEventListener("pointerleave", dim, { passive: true });
  return () => {
    doc.removeEventListener("pointermove", onMove, quiet);
    doc.removeEventListener("pointerdown", onDown, quiet);
    doc.removeEventListener("scroll", dim, quiet);
    doc.removeEventListener("click", dim, quiet);
    doc.documentElement.removeEventListener("pointerleave", dim);
    if (frame) win.cancelAnimationFrame(frame);
    light.remove();
    for (const mark of marks) mark.remove();
  };
}
