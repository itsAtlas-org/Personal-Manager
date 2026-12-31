// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Word document, or a Google Doc: on paper, with its text wrapped to the reader's width. Sizes are in
// `em` of the paper's own text (11 points), so zooming is one number on the paper.

import { memo, useId, type CSSProperties, type ReactNode } from "react";
import {
  align,
  color,
  within,
  type FlowBlock,
  type FlowDoc,
  type FlowParagraph,
  type FlowTable,
  type Picture,
} from "../../lib/docView";
import { cn } from "../ui/cn";
import { Runs } from "./Runs";
import { say, sayAs } from "../../kit/lib/words";

const em = (points: number) => `${Math.round((points / 11) * 1000) / 1000}em`;

interface Shared {
  pictures: Picture[];
  noteId: (n: number) => string;
}

export const FlowView = memo(function FlowView({ doc, zoom }: { doc: FlowDoc; zoom: number }) {
  const id = useId();
  const shared: Shared = { pictures: doc.pictures, noteId: (n) => `${id}-note-${n}` };
  return (
    <div className="pm-view-paper pm-view-flow" style={{ fontSize: `${zoom * 0.9375}rem` }}>
      <Blocks blocks={doc.blocks} {...shared} />
      {doc.notes && doc.notes.length > 0 && (
        <ol className="pm-view-notes" aria-label={sayAs("under a document's text", "Notes")}>
          {doc.notes.map((blocks, i) => (
            <li key={i} id={shared.noteId(i + 1)}>
              <Blocks blocks={blocks} {...shared} />
            </li>
          ))}
        </ol>
      )}
      {doc.truncated && (
        <p className="pm-view-cut">
          {say("This document is very long. Only its first part is shown here.")}
        </p>
      )}
    </div>
  );
});

type Item = FlowParagraph & { li: NonNullable<FlowParagraph["li"]> };
const isItem = (block: FlowBlock): block is Item => block.t === "p" && block.li != null;

function Blocks({ blocks, ...shared }: { blocks: FlowBlock[] } & Shared) {
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (isItem(block)) {
      // Items that follow each other are one list to a screen reader.
      const items: FlowParagraph[] = [];
      const first = i;
      for (; i < blocks.length; i++) {
        const next = blocks[i];
        if (!isItem(next)) break;
        items.push(next);
      }
      i--;
      out.push(
        <div role="list" key={first}>
          {items.map((item, n) => (
            <Paragraph key={n} block={item} {...shared} />
          ))}
        </div>,
      );
    } else if (block.t === "p") out.push(<Paragraph key={i} block={block} {...shared} />);
    else if (block.t === "table") out.push(<Table key={i} table={block} {...shared} />);
    else if (block.t === "page") out.push(<hr key={i} className="pm-view-page-break" />);
    else if (block.t === "rule") out.push(<hr key={i} />);
    else if (block.t === "box") {
      out.push(
        <div key={i} className="pm-view-box">
          <Blocks blocks={block.blocks} {...shared} />
        </div>,
      );
    }
  }
  return out;
}

const HEADINGS = { h1: "h1", h2: "h2", h3: "h3", h4: "h4", h5: "h5", h6: "h6" } as const;

function Paragraph({ block, pictures, noteId }: { block: FlowParagraph } & Shared) {
  const style: CSSProperties = {};
  const left = within(block.in, -200, 600);
  const first = within(block.fi, -200, 400);
  if (left) style.marginLeft = em(left);
  const before = within(block.sb, 0, 200);
  const after = within(block.sa, 0, 200);
  if (before) style.marginTop = em(before);
  if (after) style.marginBottom = em(after);
  const side = align(block.a);
  if (side) style.textAlign = side;
  const spaced = within(block.lh, 0.8, 4);
  // Word counts from its own single line, which is about 1.2 of the letters' size.
  if (spaced) style.lineHeight = Math.max(spaced * 1.2, 1.15);
  const ground = color(block.bg);
  if (ground) style.backgroundColor = ground;
  const runs = <Runs runs={block.r} pictures={pictures} size={em} noteId={noteId} />;

  if (block.li) {
    return (
      <div role="listitem" className="pm-view-item" style={style}>
        <span
          className="pm-view-marker"
          style={{
            minWidth: em(Math.max(-(first ?? -18), 9)),
            marginLeft: first ? em(first) : "-1.6em",
          }}
        >
          {block.li.m}
        </span>
        {runs}
      </div>
    );
  }
  if (first) style.textIndent = em(first);
  const Heading = HEADINGS[block.s as keyof typeof HEADINGS];
  if (Heading) return <Heading style={style}>{runs}</Heading>;
  return (
    <p className={cn(block.s && ROLES[block.s])} style={style}>
      {block.r.length > 0 ? runs : <br />}
    </p>
  );
}

const ROLES: Record<string, string> = {
  title: "pm-view-title",
  subtitle: "pm-view-subtitle",
  quote: "pm-view-quote",
  caption: "pm-view-caption",
};

function Table({ table, ...shared }: { table: FlowTable } & Shared) {
  const line = color(table.line);
  const total = table.w.reduce((sum, w) => sum + (within(w, 0, 5000) ?? 0), 0);
  return (
    <div className="pm-view-table-box">
      <table
        className={cn("pm-view-table", table.plain && "pm-view-table-plain")}
        style={line ? ({ "--paper-line": line } as CSSProperties) : undefined}
      >
        {total > 0 && (
          <colgroup>
            {table.w.map((w, i) => (
              <col key={i} style={{ width: `${((within(w, 0, 5000) ?? 0) / total) * 100}%` }} />
            ))}
          </colgroup>
        )}
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.c.map((cell, c) => {
                const Cell = row.h ? "th" : "td";
                return (
                  <Cell
                    key={c}
                    colSpan={cell.cs}
                    rowSpan={cell.rs}
                    style={{
                      backgroundColor: color(cell.bg),
                      verticalAlign: cell.va === "middle" || cell.va === "bottom" ? cell.va : "top",
                    }}
                  >
                    <Blocks blocks={cell.b} {...shared} />
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
