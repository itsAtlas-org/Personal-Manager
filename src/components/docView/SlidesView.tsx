// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A PowerPoint file's slides, each box at its place. Every size is in hundredths of the slide's own width
// (`cqw`), so a slide looks the same however wide it is drawn. Close to PowerPoint's own, not the same:
// effects, animations and unusual shapes are left out, and a chart is shown as its numbers.

import { memo, type CSSProperties } from "react";
import {
  align,
  color,
  outline,
  pictureUrl,
  within,
  type Picture,
  type SlideLine,
  type SlideShape,
  type SlidesDoc,
} from "../../lib/docView";
import { cn } from "../ui/cn";
import { Runs } from "./Runs";
import { say } from "../../kit/lib/words";

const cqw = (v: number) => `${Math.round(v * 1000) / 1000}cqw`;

export const SlidesView = memo(function SlidesView({
  doc,
  zoom,
}: {
  doc: SlidesDoc;
  zoom: number;
}) {
  return (
    <div className="pm-view-pages">
      {doc.slides.map((slide, n) => {
        const ground = slide.pic === undefined ? null : pictureUrl(doc.pictures[slide.pic]);
        return (
          <div key={n} style={{ width: `${zoom * 100}%` }} className="mb-3">
            <div
              role="group"
              aria-label={say("Slide {x} of {n}", { x: n + 1, n: doc.slides.length })}
              className="pm-view-paper pm-view-slide"
              style={{
                aspectRatio: String(within(doc.ratio, 0.2, 5) ?? 1.78),
                backgroundColor: color(slide.bg),
                backgroundImage: ground ? `url("${ground}")` : undefined,
              }}
            >
              {slide.shapes.map((shape, i) => (
                <Shape key={i} shape={shape} pictures={doc.pictures} />
              ))}
            </div>
            {slide.notes && (
              <p className="mt-1 whitespace-pre-wrap text-xs text-ink3">
                <span className="text-ink2">{say("Notes:")}</span> {slide.notes}
              </p>
            )}
          </div>
        );
      })}
      {doc.truncated && (
        <p className="text-xs text-ink3">
          {say("This deck is very long. Only its first part is shown here.")}
        </p>
      )}
    </div>
  );
});

function Shape({ shape, pictures }: { shape: SlideShape; pictures: Picture[] }) {
  const style: CSSProperties = {
    left: `${within(shape.x, -500, 500) ?? 0}%`,
    top: `${within(shape.y, -500, 500) ?? 0}%`,
    width: `${within(shape.w, 0, 1000) ?? 0}%`,
    height: `${within(shape.h, 0, 1000) ?? 0}%`,
  };
  const turned = within(shape.rot, -360, 360);
  if (turned) style.transform = `rotate(${turned}deg)`;

  if (shape.img !== undefined)
    return <SlidePicture shape={shape} style={style} pictures={pictures} />;
  if (shape.table) return <SlideTable table={shape.table} style={style} pictures={pictures} />;
  if (shape.chart) return <Chart chart={shape.chart} style={style} />;

  const edge = color(shape.line);
  if (shape.geom === "line") {
    return (
      <svg
        className="pm-view-shape"
        style={{ ...style, overflow: "visible" }}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden
      >
        <line
          x1="0"
          y1={shape.flip ? 100 : 0}
          x2="100"
          y2={shape.flip ? 0 : 100}
          stroke={edge}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
  }
  const drawn = outline(shape.path);
  return (
    <div
      className={cn(
        "pm-view-shape",
        shape.geom === "ellipse" && "pm-view-ellipse",
        shape.geom === "round" && "pm-view-round",
      )}
      style={{
        ...style,
        backgroundColor: drawn ? undefined : color(shape.bg),
        boxShadow: edge && !drawn ? `inset 0 0 0 1px ${edge}` : undefined,
      }}
    >
      {drawn && (
        <svg viewBox={`0 0 ${drawn[0]} ${drawn[1]}`} preserveAspectRatio="none" aria-hidden>
          <path
            d={drawn[2]}
            fill={color(shape.bg) ?? "none"}
            stroke={edge ?? "none"}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}
      {shape.ps && (
        <div
          className={cn(
            "pm-view-frame",
            shape.va === "middle" && "justify-center",
            shape.va === "bottom" && "justify-end",
            shape.wrap && "whitespace-pre",
          )}
        >
          <Lines lines={shape.ps} pictures={pictures} />
        </div>
      )}
    </div>
  );
}

function Lines({ lines, pictures }: { lines: SlideLine[]; pictures: Picture[] }) {
  return lines.map((line, i) => {
    const size = line.r.find((r) => r.f)?.f;
    // The marker hangs in the space before the words, which is as wide as their size asks for.
    const inset = `calc(${cqw((line.l ?? 0) * 3)} + ${line.m ? "1.2em" : "0em"})`;
    return (
      <p
        key={i}
        style={{
          textAlign: align(line.a),
          paddingLeft: line.l || line.m ? inset : undefined,
          fontSize: size ? cqw(size) : undefined,
        }}
      >
        {line.m && (
          <span className="pm-view-marker" style={{ marginLeft: "-1.2em", minWidth: "1.2em" }}>
            {line.m}
          </span>
        )}
        {line.r.length ? <Runs runs={line.r} pictures={pictures} size={cqw} /> : <br />}
      </p>
    );
  });
}

function SlidePicture({
  shape,
  style,
  pictures,
}: {
  shape: SlideShape;
  style: CSSProperties;
  pictures: Picture[];
}) {
  const url = shape.img == null ? null : pictureUrl(pictures[shape.img]);
  if (!url) return <div className="pm-view-shape pm-view-no-picture" style={style} />;
  const [left, top, right, bottom] = shape.crop ?? [0, 0, 0, 0];
  const wide = 1 / Math.max(1 - left - right, 0.01);
  const high = 1 / Math.max(1 - top - bottom, 0.01);
  return (
    <div className="pm-view-shape overflow-hidden" style={style}>
      <img
        src={url}
        alt=""
        style={{
          position: "absolute",
          width: `${wide * 100}%`,
          height: `${high * 100}%`,
          left: `${-left * wide * 100}%`,
          top: `${-top * high * 100}%`,
        }}
      />
    </div>
  );
}

function SlideTable({
  table,
  style,
  pictures,
}: {
  table: NonNullable<SlideShape["table"]>;
  style: CSSProperties;
  pictures: Picture[];
}) {
  return (
    <div className="pm-view-shape" style={style}>
      <table className="pm-view-table">
        <colgroup>
          {table.w.map((w, i) => (
            <col key={i} style={{ width: cqw(within(w, 0, 200) ?? 0) }} />
          ))}
        </colgroup>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.c.map((cell, c) => (
                <td
                  key={c}
                  colSpan={cell.cs}
                  rowSpan={cell.rs}
                  className={cn(row.h && "font-semibold")}
                  style={{ backgroundColor: color(cell.bg) }}
                >
                  <Lines lines={cell.ps} pictures={pictures} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Chart({
  chart,
  style,
}: {
  chart: NonNullable<SlideShape["chart"]>;
  style: CSSProperties;
}) {
  return (
    <div
      className="pm-view-shape overflow-auto"
      style={{ ...style, fontSize: cqw(1.6) }}
      // Its rows can be more than its box: scrolled with the keyboard too.
      tabIndex={0}
      role="group"
      aria-label={
        chart.title ? say("Chart: {title}", { title: chart.title }) : say("Chart, as its numbers")
      }
    >
      <table className="pm-view-table">
        <caption>{chart.title || say("Chart, as its numbers")}</caption>
        <thead>
          <tr>
            <th />
            {chart.series.map((s, i) => (
              <th key={i}>{s.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {chart.names.map((name, r) => (
            <tr key={r}>
              <th>{name}</th>
              {chart.series.map((s, i) => (
                <td key={i} className="text-right">
                  {s.v[r]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
