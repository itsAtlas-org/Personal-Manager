// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the document engine says a file looks like (`sidecar/pm_view.py`), and the checks each fact
// passes before it becomes part of the page. The file is somebody else's: a colour is a colour, a
// number is a number in a sensible range and a link is a web or mail address, or it isn't used.

import { safeUrl } from "./markdown";
import type { CopyInstead } from "./types";

export interface Picture {
  mime: string;
  data: string;
  w: number;
  h: number;
}

/** A stretch of text that looks the same, a picture in the line, or both keys absent: nothing. */
export interface Run {
  x?: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  small?: boolean;
  v?: "sup" | "sub";
  /** Colour and highlight, `#rrggbb`. */
  c?: string;
  h?: string;
  /** Size: points in a Word file, hundredths of the slide's width on a slide. */
  f?: number;
  ff?: "mono" | "serif";
  href?: string;
  /** The number of the note this points to. */
  n?: number;
  /** A picture in the line: its place in `pictures`, or null for one that can't be shown. */
  img?: number | null;
  w?: number;
  alt?: string;
}

export interface FlowParagraph {
  t: "p";
  s?: string;
  a?: string;
  /** Indent, first line's indent, space before and after, in points. */
  in?: number;
  fi?: number;
  sb?: number;
  sa?: number;
  lh?: number;
  bg?: string;
  li?: { m: string; l: number };
  r: Run[];
}

export interface FlowCell {
  b: FlowBlock[];
  cs?: number;
  rs?: number;
  bg?: string;
  va?: string;
}

export interface FlowTable {
  t: "table";
  rows: { c: FlowCell[]; h?: boolean }[];
  w: number[];
  /** No lines at all, or lines in this colour. */
  plain?: boolean;
  line?: string;
}

export type FlowBlock =
  FlowParagraph | FlowTable | { t: "page" } | { t: "rule" } | { t: "box"; blocks: FlowBlock[] };

export interface FlowDoc {
  kind: "flow";
  blocks: FlowBlock[];
  pictures: Picture[];
  notes?: FlowBlock[][];
  truncated?: boolean;
}

export interface PagesDoc {
  kind: "pages";
  /** Each page's width and height, in points. */
  pages: [number, number][];
  truncated?: boolean;
}

/** One page, drawn. Places are fractions of the page: left, top, width, height. */
export interface PageDrawn extends Picture {
  n: number;
  text: [number, number, number, number, string][];
  /** An address, or the number of the page it goes to. */
  links: [number, number, number, number, string | number][];
}

export interface SlideLine {
  r: Run[];
  a?: string;
  l?: number;
  m?: string;
}

export interface SlideShape {
  x: number;
  y: number;
  w: number;
  h: number;
  rot?: number;
  geom?: "ellipse" | "round" | "line";
  flip?: boolean;
  /** An outline that isn't a box: its own width, height and SVG path. */
  path?: [number, number, string];
  bg?: string;
  line?: string;
  ps?: SlideLine[];
  va?: string;
  wrap?: boolean;
  img?: number | null;
  crop?: [number, number, number, number];
  table?: {
    rows: { c: { ps: SlideLine[]; cs?: number; rs?: number; bg?: string }[]; h?: boolean }[];
    w: number[];
  };
  chart?: { title: string; names: string[]; series: { name: string; v: string[] }[] };
}

export interface SlidesDoc {
  kind: "slides";
  ratio: number;
  slides: { shapes: SlideShape[]; bg?: string; pic?: number; notes?: string }[];
  pictures: Picture[];
  truncated?: boolean;
}

/** A cell: nothing (0), plain text, or text with its style's number (-1 for none) and whether it is a
 *  number, which stands to the right. */
export type Cell = 0 | string | [string, number, 0 | 1];

export interface CellStyle {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  c?: string;
  bg?: string;
  a?: string;
  f?: number;
  w?: boolean;
}

export interface Sheet {
  name: string;
  rows: Cell[][];
  /** Columns with a width of their own, in pixels; 0 is a hidden one. */
  widths?: Record<string, number>;
  /** Row, column, rows and columns covered. */
  merges?: [number, number, number, number][];
  /** How many rows the file has, when there are more than were sent. */
  of?: number;
  /** Rows that stay on top. */
  frozen?: number;
}

export interface SheetsDoc {
  kind: "sheets";
  sheets: Sheet[];
  styles: CellStyle[];
}

export interface ImageDoc {
  kind: "image";
  mime: string;
  data: string;
}

export type DocView = FlowDoc | PagesDoc | SlidesDoc | SheetsDoc | ImageDoc;

/** The answer of `view_document`: no view means there is only the text, and `note` says why when a
 *  person would wonder. */
export interface DocumentView {
  view: DocView | null;
  /** The text was changed in PM since the file was added: the text is the newer of the two. */
  changed: boolean;
  note: string | null;
  /** It is from PM's copy, because the source couldn't give the file. */
  copy: CopyInstead | null;
  /** Instead of the document's own text: a text file with an edit that isn't where the file lives yet. */
  text: string | null;
}

const KINDS = new Set(["flow", "pages", "slides", "sheets", "image"]);

/** An earlier version of a document: with its formatting, or its text. */
export interface VersionView {
  view: DocView | null;
  text: string | null;
}

/** Whether this PM can draw the view: an engine that is newer or older may name another kind. */
export const canDraw = (view: DocView | null | undefined): view is DocView =>
  view != null && KINDS.has(view.kind);

/** Files whose text is nothing but text: their own line breaks and spaces are what they look like. */
const PLAIN = new Set(["txt", "text", "log", "json", "xml", "yaml", "yml", "ini", "toml"]);

export function isPlainText(doc: {
  title: string;
  ext: string | null;
  source_type: string;
  pm_refreshed_at: string | null;
}): boolean {
  // One saved in PM's editor is Markdown from then on.
  if (doc.source_type === "vault") return !doc.pm_refreshed_at && PLAIN.has(doc.ext ?? "");
  return doc.source_type === "index_only" && PLAIN.has(/\.(\w+)$/.exec(doc.title)?.[1] ?? "");
}

export function color(value: unknown): string | undefined {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
}

export function within(value: unknown, least: number, most: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(value, least), most)
    : undefined;
}

export function align(value: unknown): "center" | "right" | "justify" | undefined {
  return value === "center" || value === "right" || value === "justify" ? value : undefined;
}

export function link(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^(https?:|mailto:)/i.test(value)) return undefined;
  return safeUrl(value) || undefined;
}

const SHOWN_PICTURES = /^image\/(png|jpeg|gif|webp|bmp)$/;

export function pictureUrl(picture: { mime: string; data: string } | undefined): string | null {
  return picture && SHOWN_PICTURES.test(picture.mime)
    ? `data:${picture.mime};base64,${picture.data}`
    : null;
}

/** Only what an SVG path is made of: letters for its steps, numbers and spaces. */
export function outline(value: unknown): [number, number, string] | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const [w, h, d] = value as unknown[];
  return typeof w === "number" &&
    typeof h === "number" &&
    typeof d === "string" &&
    /^[MLCQZ\d\s.-]+$/.test(d)
    ? [w, h, d]
    : undefined;
}
