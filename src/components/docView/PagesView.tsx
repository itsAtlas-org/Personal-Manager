// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A PDF's pages. The document engine draws each one as a picture when the scrolling comes near it, a few
// at a time; a page not drawn yet is an empty sheet of its size, so the scrollbar is right from the
// start. The words lie over the picture, see-through, so they can be selected, copied and read aloud.

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { link, pictureUrl, type PageDrawn, type PagesDoc } from "../../lib/docView";
import { viewDocumentPages } from "../../lib/ipc";
import { say } from "../../kit/lib/words";

/** Pages asked for in one go: the engine does one thing at a time, and the first is wanted soon. */
const AT_ONCE = 2;
/** Drawn pages kept. Those furthest from the last one drawn go first. */
const KEPT = 24;
const NEAR = "900px 0px";

interface Drawn {
  page: PageDrawn;
  width: number;
}

export const PagesView = memo(function PagesView({
  doc,
  docId,
  zoom,
}: {
  doc: PagesDoc;
  docId: number;
  zoom: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  const [drawn, setDrawn] = useState<ReadonlyMap<number, Drawn>>(() => new Map());
  const [failed, setFailed] = useState(false);
  const near = useRef(new Set<number>());
  const have = useRef(drawn);
  have.current = drawn;
  const busy = useRef(false);
  const gone = useRef(false);

  // Pixels, in steps: a reader dragged a little wider keeps the pictures it has.
  const wanted = Math.min(
    Math.ceil((fit * zoom * (window.devicePixelRatio || 1)) / 200) * 200,
    3000,
  );
  const width = useRef(wanted);
  width.current = wanted;

  const draw = useCallback(async () => {
    if (busy.current || width.current <= 0) return;
    busy.current = true;
    try {
      while (!gone.current) {
        const at = width.current;
        const next = [...near.current]
          .filter((n) => have.current.get(n)?.width !== at)
          .sort((a, b) => a - b)
          .slice(0, AT_ONCE);
        if (next.length === 0) return;
        const { pages } = await viewDocumentPages(docId, next, at);
        if (gone.current) return;
        const after = new Map(have.current);
        for (const page of pages) after.set(page.n, { page, width: at });
        // One the engine left out would be asked for for ever.
        for (const n of next) if (!pages.some((p) => p.n === n)) near.current.delete(n);
        const middle = next[0];
        for (const n of [...after.keys()]
          .filter((n) => !near.current.has(n))
          .sort((a, b) => Math.abs(b - middle) - Math.abs(a - middle))
          .slice(0, Math.max(after.size - KEPT, 0)))
          after.delete(n);
        have.current = after;
        setDrawn(after);
        setFailed(false);
      }
    } catch {
      if (!gone.current) setFailed(true);
    } finally {
      busy.current = false;
    }
  }, [docId]);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setFit(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const sheets = [...el.querySelectorAll<HTMLElement>("[data-page]")];
    if (typeof IntersectionObserver === "undefined") {
      for (const s of sheets.slice(0, AT_ONCE)) near.current.add(Number(s.dataset.page));
      void draw();
      return;
    }
    const watch = new IntersectionObserver(
      (seen) => {
        for (const s of seen) {
          const n = Number((s.target as HTMLElement).dataset.page);
          if (s.isIntersecting) near.current.add(n);
          else near.current.delete(n);
        }
        void draw();
      },
      { rootMargin: NEAR },
    );
    for (const s of sheets) watch.observe(s);
    return () => watch.disconnect();
  }, [doc, draw]);

  // Wider or closer: the same pages, sharper. After a pause, so a drag asks once.
  useEffect(() => {
    if (wanted <= 0) return;
    const later = setTimeout(() => void draw(), have.current.size ? 250 : 0);
    return () => clearTimeout(later);
  }, [wanted, draw]);

  const goTo = useCallback((n: number) => {
    box.current?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: "start" });
  }, []);

  return (
    <div ref={box} className="pm-view-pages">
      {failed && (
        <p role="status" className="mb-2 text-xs text-st-due">
          {say("PM couldn't draw this page.")}{" "}
          <button type="button" className="underline" onClick={() => void draw()}>
            {say("Try again")}
          </button>
        </p>
      )}
      {doc.pages.map(([w, h], n) => (
        <div
          key={n}
          data-page={n}
          role="group"
          aria-label={say("Page {x} of {n}", { x: n + 1, n: doc.pages.length })}
          className="pm-view-paper pm-view-page"
          style={{ width: `${zoom * 100}%`, aspectRatio: `${w || 1} / ${h || 1}` }}
        >
          {drawn.has(n) && (
            <Page page={drawn.get(n)!.page} ratio={(h || 1) / (w || 1)} goTo={goTo} />
          )}
        </div>
      ))}
      {doc.truncated && (
        <p className="text-xs text-ink3">
          {say("This PDF is very long. Only its first part is shown here.")}
        </p>
      )}
    </div>
  );
});

const pc = (v: number) => `${v * 100}%`;

const Page = memo(function Page({
  page,
  ratio,
  goTo,
}: {
  page: PageDrawn;
  ratio: number;
  goTo: (n: number) => void;
}) {
  const url = pictureUrl(page);
  const high = 1000 * ratio;
  return (
    <>
      {url && <img src={url} alt="" draggable={false} />}
      <svg viewBox={`0 0 1000 ${high}`} preserveAspectRatio="none" className="pm-view-words">
        {page.text.map(([x, y, w, h, words], i) => (
          <text
            key={i}
            x={x * 1000}
            y={(y + h * 0.8) * high}
            fontSize={Math.max(h * high, 1)}
            textLength={Math.max(w * 1000, 1)}
            lengthAdjust="spacingAndGlyphs"
          >
            {words}
          </text>
        ))}
      </svg>
      {page.links.map(([x, y, w, h, to], i) => {
        const style = { left: pc(x), top: pc(y), width: pc(w), height: pc(h) };
        if (typeof to === "number") {
          return (
            <button
              key={i}
              type="button"
              className="pm-view-link"
              style={style}
              aria-label={say("Go to page {x}", { x: to + 1 })}
              onClick={() => goTo(to)}
            />
          );
        }
        const href = link(to);
        return href ? (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="pm-view-link"
            style={style}
            title={href}
            aria-label={href}
          />
        ) : null;
      })}
    </>
  );
});
