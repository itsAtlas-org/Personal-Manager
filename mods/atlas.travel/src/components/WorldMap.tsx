// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map that fills the window: the wheel, two fingers or the buttons zoom it, a drag moves it, and a press on a
// country or a town says what was there. Everything on it is in words in the panel beside it.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { prefersReducedMotion } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import {
  fitted,
  flat,
  moved,
  onScreen,
  under,
  zoomed,
  type Size,
  type Spot,
  type View,
} from "../map/flat";
import { countryOutlines, outlineOf } from "../map/outlines";
import { drawMap, type Drawing } from "../map/paint";
import { isInside } from "../map/shapes";
import { countryName } from "../places/world";
import type { Place } from "../trips/types";
import { cornersOf, useMapLook, useSize } from "./canvas";
import { MinusIcon, PlusIcon, WholeIcon } from "./icons";
import { placeText } from "./words";

/** A country, or one town of it. */
export interface Chosen {
  country: string;
  town: string | null;
}

/** A town on the map, with its country for when it is pressed. */
export type MapDot = Drawing["dots"][number] & { place: Place };

function MapButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="pm-icon-btn inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-ink2 transition hover:bg-surface hover:text-ink"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const ROOM = 60;
/** How far a press may slip and still be one. */
const SLIP = 5;
const NEAR_DOT = 11;
const STEP = 1.7;
const KEY_MOVE = 90;
const GLIDE_MS = 260;

export function WorldMap({
  drawing,
  dots,
  fit,
  chosen,
  onChoose,
}: {
  drawing: Omit<Drawing, "dots" | "chosen">;
  dots: readonly MapDot[];
  /** What is in view at first, and when this is another list. */
  fit: readonly Spot[];
  chosen: Chosen | null;
  onChoose: (chosen: Chosen | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const look = useMapLook(box);
  const view = useRef<View | null>(null);
  const [over, setOver] = useState<{ at: Spot; text: string } | null>(null);

  const draw = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    draw.current = () => {
      const element = canvas.current;
      if (!element || !size || !look || !view.current) return;
      const pen = element.getContext("2d");
      if (!pen) return;
      const ratio = Math.min(3, window.devicePixelRatio || 1);
      const [wide, high] = [Math.round(size.width * ratio), Math.round(size.height * ratio)];
      // To set a canvas's size clears it, and takes time.
      if (element.width !== wide || element.height !== high) {
        element.width = wide;
        element.height = high;
      }
      const all = { ...drawing, dots, chosen: chosen?.country ?? null };
      drawMap(pen, view.current, size, ratio, all, look);
    };
  });
  /** One drawing for each frame, however often it moves in between. */
  const frame = useRef(0);
  const soon = useCallback(() => {
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      draw.current();
    });
  }, []);
  const glide = useRef(0);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      cancelAnimationFrame(glide.current);
    },
    [],
  );

  const show = (next: View) => {
    cancelAnimationFrame(glide.current);
    view.current = next;
    soon();
  };
  /** Go there so that the eye can follow. */
  const glideTo = (next: View) => {
    const from = view.current;
    if (from === null || prefersReducedMotion()) {
      show(next);
      return;
    }
    cancelAnimationFrame(glide.current);
    const across = next.x - from.x - Math.round(next.x - from.x);
    const begun = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - begun) / GLIDE_MS);
      const eased = 1 - (1 - t) ** 3;
      const scale = from.scale * (next.scale / from.scale) ** eased;
      // As the scale goes evenly for the eye, so the middle has to follow it.
      const same = Math.abs(next.scale - from.scale) < 1e-6 * from.scale;
      const share = same ? eased : (1 / from.scale - 1 / scale) / (1 / from.scale - 1 / next.scale);
      view.current =
        t === 1
          ? next
          : { x: from.x + across * share, y: from.y + (next.y - from.y) * share, scale };
      draw.current();
      if (t < 1) glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  };

  const fitView = (size: Size): View => fitted(fit, size, Math.min(ROOM, size.width / 8), 10);
  const shown = useRef<readonly Spot[] | null>(null);
  useEffect(() => {
    if (!size) return;
    const first = view.current === null;
    if (shown.current !== fit) {
      shown.current = fit;
      if (first) view.current = fitView(size);
      else glideTo(fitView(size));
    } else if (view.current !== null) view.current = moved(view.current, size, 0, 0);
  });
  useEffect(soon, [soon, drawing, dots, chosen, size, look]);

  // A country that was chosen in the panel comes into view.
  const pressed = useRef<Chosen | null>(null);
  useEffect(() => {
    if (chosen === null || chosen === pressed.current || !size || !view.current) return;
    const dot = dots.find(
      ({ place }) => place.country === chosen.country && place.town === chosen.town,
    );
    const outline = outlineOf(chosen.country);
    const spots = dot ? [flat(dot.at)] : outline ? cornersOf(outline) : [];
    if (spots.length > 0) glideTo(fitted(spots, size, ROOM, 12));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only for another choice, not when the map is moved.
  }, [chosen, size === null]);

  /** What is under a point of the window. */
  const find = (point: Spot): { chosen: Chosen; text: string } | null => {
    if (!size || !view.current) return null;
    const now = view.current;
    let [best, least]: [MapDot | null, number] = [null, NEAR_DOT];
    for (const dot of dots) {
      const at = onScreen(now, size, flat(dot.at));
      const far = Math.hypot(at[0] - point[0], at[1] - point[1]);
      if (far < least) [best, least] = [dot, far];
    }
    if (best) {
      const { place } = best;
      const town = place.town === "" ? null : place.town;
      const text = town === null ? countryName(place.country) : placeText(place);
      return { chosen: { country: place.country, town }, text };
    }
    const spot = under(now, size, point);
    const country = countryOutlines().find((shape) => isInside(shape, spot))?.code;
    if (country === undefined || country === "00") return null;
    return { chosen: { country, town: null }, text: countryName(country) };
  };

  const pointOf = (event: { clientX: number; clientY: number }): Spot => {
    const at = box.current?.getBoundingClientRect();
    return [event.clientX - (at?.left ?? 0), event.clientY - (at?.top ?? 0)];
  };

  // React listens to the wheel without the right to keep the page from scrolling.
  useEffect(() => {
    const element = box.current;
    if (!element || !size) return;
    const turn = (event: WheelEvent) => {
      event.preventDefault();
      if (!view.current) return;
      const lines = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? size.height : 1;
      // Two fingers on a touchpad come as a wheel with Ctrl, in much smaller steps.
      const times = Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.012 : 0.0022));
      setOver(null);
      show(zoomed(view.current, size, Math.min(3, Math.max(1 / 3, times)), pointOf(event)));
    };
    element.addEventListener("wheel", turn, { passive: false });
    return () => element.removeEventListener("wheel", turn);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest of it reads what is there when it turns.
  }, [size]);

  /** The fingers that are down, or the mouse. */
  const down = useRef(new Map<number, Spot>());
  const slipped = useRef(0);
  const press = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (down.current.size === 0) slipped.current = 0;
    down.current.set(event.pointerId, pointOf(event));
    setOver(null);
  };
  const move = (event: PointerEvent) => {
    const now = pointOf(event);
    const before = down.current.get(event.pointerId);
    if (before === undefined) {
      const found = find(now);
      setOver(found && { at: now, text: found.text });
      return;
    }
    if (!size || !view.current) return;
    const other = [...down.current].find(([id]) => id !== event.pointerId)?.[1];
    down.current.set(event.pointerId, now);
    slipped.current += Math.hypot(now[0] - before[0], now[1] - before[1]);
    if (!other) {
      if (slipped.current > SLIP) {
        show(moved(view.current, size, now[0] - before[0], now[1] - before[1]));
      }
      return;
    }
    const middle = (a: Spot): Spot => [(a[0] + other[0]) / 2, (a[1] + other[1]) / 2];
    const apart = (a: Spot) => Math.max(1, Math.hypot(a[0] - other[0], a[1] - other[1]));
    const [was, is] = [middle(before), middle(now)];
    const closer = zoomed(view.current, size, apart(now) / apart(before), was);
    show(moved(closer, size, is[0] - was[0], is[1] - was[1]));
  };
  const lift = (event: PointerEvent) => {
    if (!down.current.delete(event.pointerId) || event.type !== "pointerup") return;
    if (slipped.current > SLIP || down.current.size > 0) return;
    const found = find(pointOf(event))?.chosen ?? null;
    pressed.current = found;
    onChoose(found);
  };

  const closer = (times: number, at?: Spot) => {
    if (!size || !view.current) return;
    glideTo(zoomed(view.current, size, times, at ?? [size.width / 2, size.height / 2]));
  };
  const whole = () => {
    if (size) glideTo(fitView(size));
  };
  const key = (event: KeyboardEvent) => {
    if (!size || !view.current || event.ctrlKey || event.metaKey || event.altKey) return;
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [KEY_MOVE, 0],
      ArrowRight: [-KEY_MOVE, 0],
      ArrowUp: [0, KEY_MOVE],
      ArrowDown: [0, -KEY_MOVE],
    };
    if (event.key in steps) glideTo(moved(view.current, size, ...steps[event.key]));
    else if (event.key === "+" || event.key === "=") closer(STEP);
    else if (event.key === "-") closer(1 / STEP);
    else if (event.key === "0") whole();
    else if (event.key === "Escape" && chosen !== null) onChoose(null);
    else return;
    event.preventDefault();
  };

  return (
    <div ref={box} className="relative h-full min-h-0 w-full overflow-hidden bg-surface">
      <div
        role="application"
        tabIndex={0}
        aria-label={say("Map of where you've been")}
        aria-description={say("Arrow keys move it, plus and minus zoom, 0 shows everything.")}
        className="absolute inset-0 cursor-grab touch-none select-none outline-offset-[-3px] active:cursor-grabbing"
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={lift}
        onPointerCancel={lift}
        onPointerLeave={() => setOver(null)}
        onDoubleClick={(event) => closer(2.2, pointOf(event))}
        onKeyDown={key}
      >
        <canvas ref={canvas} aria-hidden className="h-full w-full" />
      </div>
      {over !== null && size && (
        <p
          aria-hidden
          className="pointer-events-none absolute z-10 max-w-56 rounded-[var(--radius-sm)] border border-ink4 bg-panel px-2 py-1 text-xs text-ink shadow-lg"
          style={{
            top: Math.min(over.at[1] + 16, size.height - 32),
            ...(over.at[0] > size.width / 2
              ? { right: size.width - over.at[0] + 10 }
              : { left: over.at[0] + 14 }),
          }}
        >
          {over.text}
        </p>
      )}
      <div className="absolute bottom-3 right-3 flex flex-col gap-1 rounded-[var(--radius-sm)] border border-ink4 bg-panel p-1 shadow-lg">
        <MapButton label={say("Zoom in")} onClick={() => closer(STEP)}>
          <PlusIcon />
        </MapButton>
        <MapButton label={say("Zoom out")} onClick={() => closer(1 / STEP)}>
          <MinusIcon />
        </MapButton>
        <MapButton label={say("Show everything")} onClick={whole}>
          <WholeIcon />
        </MapButton>
      </div>
    </div>
  );
}
