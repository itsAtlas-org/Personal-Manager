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
/** A mark that never got its animation is taken away anyway. */
const MARK_MS = 900;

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
  light.hidden = true;
  const spot = doc.createElement("div");
  spot.className = "pm-glow-spot";
  light.append(spot);
  doc.body.append(light);

  let frame = 0;
  let last: PointerEvent | null = null;
  /** The panel the light is laid over now, and where that panel was. */
  let on: HTMLElement | null = null;
  let where = "";
  const dim = () => {
    last = null;
    on = null;
    light.hidden = true;
  };
  const draw = () => {
    frame = 0;
    if (!last) return;
    const over = last.target instanceof win.Element ? last.target.closest(LIT) : null;
    if (!usable(over) || !lively(win)) {
      on = null;
      light.hidden = true;
      return;
    }
    const box = over.getBoundingClientRect();
    // Laid over the panel once, and again only when the panel is another one or has moved: a new size is a
    // new drawing. Following the pointer is then a shift of a finished picture, which costs next to nothing.
    const now = `${box.left} ${box.top} ${box.width} ${box.height}`;
    if (over !== on || now !== where) {
      light.style.left = `${box.left}px`;
      light.style.top = `${box.top}px`;
      light.style.width = `${box.width}px`;
      light.style.height = `${box.height}px`;
      light.style.borderRadius = win.getComputedStyle(over).borderRadius;
      on = over;
      where = now;
    }
    spot.style.transform = `translate3d(${last.clientX - box.left}px, ${last.clientY - box.top}px, 0)`;
    light.hidden = false;
  };
  const onMove = (e: PointerEvent) => {
    // A finger has no hover, and a drag has its own feedback.
    if (e.pointerType === "touch" || e.buttons !== 0) return dim();
    last = e;
    if (!frame) frame = win.requestAnimationFrame(draw);
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !(e.target instanceof win.Element)) return;
    if (!usable(e.target.closest(PRESSED)) || !lively(win) || !ripples(win)) return;
    const mark = doc.createElement("span");
    mark.className = "pm-press";
    mark.setAttribute("aria-hidden", "true");
    mark.style.left = `${e.clientX}px`;
    mark.style.top = `${e.clientY}px`;
    const gone = () => mark.remove();
    mark.addEventListener("animationend", gone, { once: true });
    win.setTimeout(gone, MARK_MS);
    doc.body.append(mark);
  };

  const quiet = { passive: true, capture: true } as const;
  doc.addEventListener("pointermove", onMove, quiet);
  doc.addEventListener("pointerdown", onDown, quiet);
  doc.addEventListener("scroll", dim, quiet);
  // A click may take the panel away or give it another look: the next move lights what is there then.
  doc.addEventListener("click", dim, quiet);
  doc.documentElement.addEventListener("pointerleave", dim, quiet);
  return () => {
    doc.removeEventListener("pointermove", onMove, quiet);
    doc.removeEventListener("pointerdown", onDown, quiet);
    doc.removeEventListener("scroll", dim, quiet);
    doc.removeEventListener("click", dim, quiet);
    doc.documentElement.removeEventListener("pointerleave", dim, quiet);
    if (frame) win.cancelAnimationFrame(frame);
    light.remove();
  };
}
