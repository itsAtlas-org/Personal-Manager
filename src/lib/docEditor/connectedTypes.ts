// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Word file or a Google Doc as the document engine hands it to the editor and takes it back
// (`sidecar/pm_edit.py`). `k` is a block's number, `at` a kept thing's: places in the file as it was read.

export interface Look {
  b?: boolean | "none";
  i?: boolean | "none";
  c?: string;
  h?: string;
  f?: number;
  ff?: "mono" | "serif";
  small?: boolean;
  caps?: boolean;
}

export interface EditRun {
  x?: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  v?: "sup" | "sub";
  c?: string;
  h?: string;
  href?: string;
  code?: boolean;
  look?: Look;
  /** Something PM keeps: its number, and what to show of it. */
  at?: number;
  what?: string;
  img?: number | null;
  w?: number;
  alt?: string;
}

export interface EditParagraph {
  t: "p";
  k?: number;
  s?: string;
  a?: string;
  li?: { m?: string; l: number; o: boolean };
  in?: number;
  fi?: number;
  sb?: number;
  sa?: number;
  bg?: string;
  look?: Look;
  r: EditRun[];
}

export interface EditCell {
  k?: number;
  b: EditBlock[];
  bg?: string;
  cs?: number;
  rs?: number;
}

export interface EditTable {
  t: "table";
  k?: number;
  rows: { k?: number; h?: boolean; c: EditCell[] }[];
  fixed?: boolean;
}

export type EditBlock =
  | EditParagraph
  | EditTable
  | { t: "rule"; k?: number }
  | { t: "keep"; k: number; what?: string; x?: string; b?: EditBlock[] };
