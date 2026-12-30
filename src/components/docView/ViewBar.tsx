// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The row over a document in the reader: formatted or text, how large, how wide.

import type { ReactNode } from "react";
import { IconButton, SegmentedControl } from "../ui";

export type Shown = "formatted" | "text";

const STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function ViewBar({
  shown,
  photo,
  onShown,
  zoom,
  onZoom,
  wide,
  onWide,
  children,
}: {
  /** Absent when there is only the text. */
  shown?: Shown;
  /** A photo has no formatting to speak of. */
  photo: boolean;
  onShown: (shown: Shown) => void;
  zoom: number;
  onZoom: (zoom: number) => void;
  wide: boolean;
  onWide: (wide: boolean) => void;
  children?: ReactNode;
}) {
  const closer = STEPS.find((s) => s > zoom);
  const farther = STEPS.filter((s) => s < zoom).pop();
  return (
    <div
      role="group"
      aria-label="How the document is shown"
      data-help="document-view"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule px-4 py-1.5"
    >
      {shown && (
        <SegmentedControl
          ariaLabel="Show"
          options={[
            { value: "formatted", label: photo ? "Photo" : "Formatted" },
            { value: "text", label: "Text" },
          ]}
          value={shown}
          onChange={onShown}
        />
      )}
      {shown === "formatted" && (
        <div className="flex items-center" role="group" aria-label="Zoom">
          <IconButton
            label="Zoom out"
            // Not `disabled`: at the last step that would take the focus from the button just pressed.
            aria-disabled={!farther}
            onClick={() => farther && onZoom(farther)}
          >
            −
          </IconButton>
          <button
            type="button"
            onClick={() => onZoom(1)}
            title="Fit the width"
            className="min-h-[var(--tap-min,24px)] w-12 text-center text-xs tabular-nums text-ink3 hover:text-ink"
          >
            {Math.round(zoom * 100)}%
          </button>
          <IconButton
            label="Zoom in"
            aria-disabled={!closer}
            onClick={() => closer && onZoom(closer)}
          >
            +
          </IconButton>
        </div>
      )}
      <button
        type="button"
        onClick={() => onWide(!wide)}
        className="min-h-[var(--tap-min,24px)] text-xs text-accent-text hover:brightness-110"
        title={wide ? "Put the document back at the side" : "Use the whole window for the document"}
      >
        {wide ? "Side view" : "Full width"}
      </button>
      {children && <div className="ml-auto">{children}</div>}
    </div>
  );
}
