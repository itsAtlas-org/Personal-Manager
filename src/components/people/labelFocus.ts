// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where focus goes when a label is deleted: its ⋯ button, which the question gave focus back to, goes with
// its row a moment later. By the rows' own marks (`LabelItem`, `FilterRail`).

/** The labels drawn after this one, top to bottom. */
export function labelsDrawnAfter(rail: HTMLElement | null, id: number): number[] {
  const rows = [...(rail?.querySelectorAll<HTMLElement>("[data-label-drop]") ?? [])];
  const drawn = rows.map((el) => Number(el.dataset.labelDrop)).filter(Number.isInteger);
  const at = drawn.indexOf(id);
  return at < 0 ? [] : drawn.slice(at + 1);
}

/** Focus the first of these labels that still has a row, or "Add a label" when none has. */
export function focusLabelRow(rail: HTMLElement | null, ids: readonly number[]): void {
  const row = ids
    .map((id) => rail?.querySelector<HTMLElement>(`[data-label-drop="${id}"] [data-label-main]`))
    .find(Boolean);
  (row ?? rail?.querySelector<HTMLElement>("[data-label-add]"))?.focus();
}
