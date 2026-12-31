// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Text with its formatting, in a Word document and on a slide.

import type { CSSProperties, ReactNode } from "react";
import { color, link, pictureUrl, within, type Picture, type Run } from "../../lib/docView";
import { cn } from "../ui/cn";
import { say } from "../../kit/lib/words";

interface Props {
  runs: Run[];
  pictures: Picture[];
  /** A run's size as CSS. */
  size: (value: number) => string;
  /** Where the note with this number is, for its mark in the text. */
  noteId?: (n: number) => string;
}

export function Runs({ runs, pictures, size, noteId }: Props) {
  return runs.map((run, i) => <OneRun key={i} run={run} {...{ pictures, size, noteId }} />);
}

function OneRun({ run, pictures, size, noteId }: Omit<Props, "runs"> & { run: Run }) {
  if (run.img !== undefined) return <InLine run={run} pictures={pictures} />;
  if (typeof run.x !== "string") return null;
  const style: CSSProperties = {};
  if (run.f) style.fontSize = size(run.f);
  const ink = color(run.c);
  if (ink) style.color = ink;
  const mark = color(run.h);
  if (mark) style.backgroundColor = mark;
  let shown: ReactNode = run.x;
  if (run.v === "sup") shown = <sup>{shown}</sup>;
  else if (run.v === "sub") shown = <sub>{shown}</sub>;
  if (run.b) shown = <strong>{shown}</strong>;
  if (run.i) shown = <em>{shown}</em>;
  if (run.u) shown = <u>{shown}</u>;
  if (run.s) shown = <s>{shown}</s>;
  const look = cn(
    run.ff === "mono" && "pm-view-mono",
    run.ff === "serif" && "pm-view-serif",
    run.small && "pm-view-small-caps",
  );
  if (run.n !== undefined && noteId) {
    return (
      <a href={`#${noteId(run.n)}`} onClick={(e) => goTo(e, noteId(run.n!))} style={style}>
        {shown}
      </a>
    );
  }
  const href = link(run.href);
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={look} style={style} title={href}>
        {shown}
      </a>
    );
  }
  if (!look && Object.keys(style).length === 0) return shown;
  return (
    <span className={look || undefined} style={style}>
      {shown}
    </span>
  );
}

/** Scrolls to a note without putting its name in the window's address. */
function goTo(e: React.MouseEvent, id: string) {
  e.preventDefault();
  document.getElementById(id)?.scrollIntoView({ block: "center" });
}

function InLine({ run, pictures }: { run: Run; pictures: Picture[] }) {
  const url = run.img == null ? null : pictureUrl(pictures[run.img]);
  const width = within(run.w, 1, 2000);
  if (!url) {
    return <span className="pm-view-no-picture">{run.alt || say("Picture PM can't show")}</span>;
  }
  return (
    <img
      src={url}
      alt={run.alt ?? ""}
      className="pm-view-picture"
      style={width ? { width: `${width / 11}em` } : undefined}
    />
  );
}
