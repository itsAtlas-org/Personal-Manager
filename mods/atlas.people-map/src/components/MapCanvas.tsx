// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map: everybody as a dot, what joins them as lines, and the names and words there is room for. Drag it,
// turn the wheel, or use the arrow keys and + and -. What it says is also in the list, which is the way in for
// whoever can't use a picture.

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Button, cn } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import type { Graph } from "../people/graph";
import { layOut, radiusOf, type Places } from "../people/layout";
import type { Mode } from "../people/palette";
import { NAME_PX, WORD_PX, readable } from "../people/room";
import {
  bringIn,
  drawnRadius,
  fit,
  moveBy,
  steppedZoom,
  wheelFactor,
  zoomAt,
  type Size,
  type View,
} from "../people/view";
import { DotShape, coloursOf, type Slots } from "./DotShape";
import { nameOf } from "./names";

const NOWHERE: Places = new Map();
/** A press that moves no further than this is a click. */
const CLICK_PX = 4;
const STEP = 1.4;
const KEY_PX = 60;
/** With no more than this many lit, each has its name. */
const ALL_NAMED = 40;

interface DrawingProps {
  graph: Graph;
  places: Places;
  slots: Slots;
  mode: Mode;
  /** The zoom, in steps. */
  k: number;
  /** Who isn't dimmed; null for everybody. */
  lit: ReadonlySet<string> | null;
  /** The one they are lit for: only their own lines are lit with them. */
  centre: string | null;
  selected: string | null;
}

/** Everything on the map. It is drawn again when what it shows changes, and not when the map only moves. */
const Drawing = memo(function Drawing({
  graph,
  places,
  slots,
  mode,
  k,
  lit,
  centre,
  selected,
}: DrawingProps) {
  const isLit = (id: string) => lit === null || lit.has(id);
  const isLineLit = (a: string, b: string) =>
    centre === null ? isLit(a) && isLit(b) : a === centre || b === centre;
  // A few lit ones all have their names. Among many, a name and a word are there where there is room.
  const few = lit !== null && lit.size <= ALL_NAMED;
  const room = useMemo(
    () =>
      readable(
        graph,
        places,
        k,
        (id) => nameOf(graph.byId.get(id)),
        few ? { dots: lit, lines: graph.lines.filter(({ a, b }) => isLineLit(a, b)) } : undefined,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isLineLit is `lit` and `centre`
    [graph, places, k, lit, centre],
  );
  // Seen from far away, a large address book is mostly lines: the dots have to stand out from them.
  const crowded = k < 0.5;
  const words = room.words.filter(({ line }) => {
    const [a, b] = line.split(" ");
    return isLineLit(a, b);
  });
  return (
    <>
      <g>
        {graph.lines.map(({ id, a, b, you }) => {
          const [from, to] = [places.get(a), places.get(b)];
          if (!from || !to) return null;
          const strong = lit !== null && isLineLit(a, b);
          return (
            <line
              key={id}
              data-line={id}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={strong ? "var(--ink2)" : you ? "var(--border2)" : "var(--ink4)"}
              strokeWidth={(strong ? 2 : 1.4) / k}
              opacity={strong ? 1 : lit !== null ? 0.2 : crowded ? 0.45 : 1}
            />
          );
        })}
      </g>
      <g>
        {graph.dots.map((dot) => {
          const at = places.get(dot.id);
          if (!at) return null;
          const r = drawnRadius(radiusOf(dot.ties), k);
          return (
            <g
              key={dot.id}
              data-dot={dot.id}
              transform={`translate(${at.x} ${at.y})`}
              opacity={isLit(dot.id) ? 1 : 0.2}
            >
              {/* Easier to press than it is large. */}
              <circle r={r + 5 / k} fill="transparent" />
              {dot.id === selected && (
                <circle r={r + 4 / k} fill="none" stroke="var(--accent-text)" strokeWidth={2 / k} />
              )}
              <DotShape
                colours={coloursOf(dot, slots, mode)}
                r={r}
                line={1 / k}
                hollow={dot.kind === "name"}
              />
            </g>
          );
        })}
      </g>
      <g textAnchor="middle" fill="var(--ink3)" fontSize={WORD_PX / k} strokeWidth={3 / k}>
        {words.map(({ key, word, x, y }) => (
          <text key={key} x={x} y={y + (WORD_PX * 0.35) / k}>
            {word}
          </text>
        ))}
      </g>
      <g textAnchor="middle" fill="var(--ink)" fontSize={NAME_PX / k} strokeWidth={3 / k}>
        {graph.dots.map((dot) => {
          const at = places.get(dot.id);
          const named = isLit(dot.id) && room.names.has(dot.id);
          if (!at || !named) return null;
          const below = drawnRadius(radiusOf(dot.ties), k) + (NAME_PX + 2) / k;
          return (
            <text
              key={dot.id}
              data-dot={dot.id}
              x={at.x}
              y={at.y + below}
              fontWeight={dot.kind === "you" || dot.id === selected ? 600 : undefined}
              fill={dot.kind === "name" ? "var(--ink3)" : undefined}
            >
              {nameOf(dot)}
            </text>
          );
        })}
      </g>
    </>
  );
});

export interface MapCanvasProps {
  graph: Graph;
  slots: Slots;
  mode: Mode;
  /** Whom a search or a label left; null for no such choice. */
  found: ReadonlySet<string> | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

export function MapCanvas({ graph, slots, mode, found, selected, onSelect }: MapCanvasProps) {
  const pane = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [places, setPlaces] = useState<Places>(NOWHERE);
  const [moved, setMoved] = useState<View | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const el = pane.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width > 0 && height > 0) setSize({ width, height });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const last = useRef(places);
  useEffect(
    () =>
      layOut(graph, last.current, (next) => {
        last.current = next;
        setPlaces(next);
      }),
    [graph],
  );

  // Until the person moves the map it shows everybody, also when the window or the people change.
  const whole = useMemo(() => fit(places, size ?? { width: 0, height: 0 }), [places, size]);
  const view = moved ?? whole;
  const change = useCallback(
    (how: (view: View) => View) => setMoved((now) => how(now ?? whole)),
    [whole],
  );
  const zoom = useCallback(
    (factor: number, at?: { x: number; y: number }) =>
      change((v) =>
        zoomAt(v, factor, at?.x ?? (size?.width ?? 0) / 2, at?.y ?? (size?.height ?? 0) / 2),
      ),
    [change, size],
  );

  // Somebody picked in the list beside the map may be outside the pane.
  useEffect(() => {
    const at = selected === null ? undefined : last.current.get(selected);
    if (!at || !size) return;
    setMoved((now) => {
      const view = now ?? whole;
      const next = bringIn(view, at, size);
      return next === view ? now : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when somebody else is picked
  }, [selected]);

  // React listens for the wheel passively, and the page must not scroll with it.
  useEffect(() => {
    const el = pane.current;
    if (!el) return;
    const turn = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      // A swipe sideways on a trackpad moves the map; a pinch arrives as a turn with Ctrl held.
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        change((v) => moveBy(v, -e.deltaX, 0));
        return;
      }
      zoom(wheelFactor(e.ctrlKey ? e.deltaY * 6 : e.deltaY), {
        x: e.clientX - box.left,
        y: e.clientY - box.top,
      });
    };
    el.addEventListener("wheel", turn, { passive: false });
    return () => el.removeEventListener("wheel", turn);
  }, [change, zoom]);

  const press = useRef<{ x: number; y: number; dot: string | null; moved: boolean } | null>(null);
  const dotAt = (target: EventTarget) =>
    (target as Element).closest("[data-dot]")?.getAttribute("data-dot") ?? null;
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    press.current = { x: e.clientX, y: e.clientY, dot: dotAt(e.target), moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const from = press.current;
    if (!from) {
      setHovered(dotAt(e.target));
      return;
    }
    const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
    if (!from.moved && Math.hypot(dx, dy) <= CLICK_PX) return;
    press.current = { ...from, x: e.clientX, y: e.clientY, moved: true };
    setDragging(true);
    change((v) => moveBy(v, dx, dy));
  };
  const onUp = () => {
    const from = press.current;
    press.current = null;
    setDragging(false);
    if (from && !from.moved) onSelect(from.dot);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const does = new Map<string, () => void>([
      ["ArrowLeft", () => change((v) => moveBy(v, KEY_PX, 0))],
      ["ArrowRight", () => change((v) => moveBy(v, -KEY_PX, 0))],
      ["ArrowUp", () => change((v) => moveBy(v, 0, KEY_PX))],
      ["ArrowDown", () => change((v) => moveBy(v, 0, -KEY_PX))],
      ["+", () => zoom(STEP)],
      ["=", () => zoom(STEP)],
      ["-", () => zoom(1 / STEP)],
      ["0", () => setMoved(null)],
    ]).get(e.key);
    if (e.key === "Escape") onSelect(null);
    if (!does) return;
    e.preventDefault();
    does();
  };

  const centre = [hovered, selected].find((id) => id !== null && graph.byId.has(id)) ?? null;
  const lit = useMemo(() => {
    if (centre === null) return found;
    return new Set([centre, ...(graph.near.get(centre) ?? [])]);
  }, [centre, found, graph]);

  return (
    <div className="relative min-h-0 min-w-0 flex-1" data-help="people-map-look">
      <div
        ref={pane}
        tabIndex={0}
        role="group"
        aria-label={say("Map of who knows whom. The arrow keys move it, and + and - zoom.")}
        data-moving={dragging}
        className="pm-people-map absolute inset-0 overflow-hidden"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          press.current = null;
          setDragging(false);
        }}
        onPointerLeave={() => setHovered(null)}
        onKeyDown={onKeyDown}
      >
        <svg
          role="img"
          aria-label={say("{people}, {lines}. The list says the same in words.", {
            people: sayCount(graph.dots.length, "{n} person", "{n} people"),
            lines: sayCount(graph.lines.length, "{n} line between them", "{n} lines between them"),
          })}
          className="block h-full w-full"
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <Drawing
              graph={graph}
              places={places}
              slots={slots}
              mode={mode}
              k={steppedZoom(view.k)}
              lit={lit}
              centre={centre}
              selected={selected}
            />
          </g>
        </svg>
      </div>
      <div className="absolute bottom-3 left-3 flex gap-1 rounded-[var(--radius-sm)] border border-ink4 bg-surface p-0.5">
        <Button variant="tertiary" size="sm" aria-label={say("Zoom in")} onClick={() => zoom(STEP)}>
          +
        </Button>
        <Button
          variant="tertiary"
          size="sm"
          aria-label={say("Zoom out")}
          onClick={() => zoom(1 / STEP)}
        >
          −
        </Button>
        <Button
          variant="tertiary"
          size="sm"
          className={cn(moved === null && "opacity-60")}
          onClick={() => setMoved(null)}
        >
          {say("Show everybody")}
        </Button>
      </div>
    </div>
  );
}
