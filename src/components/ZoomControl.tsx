// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The − 100% + of a document, in the reader and wherever else one is shown (lib/docZoom.ts).

import { zoomStep, type DocZoom } from "../lib/docZoom";
import { IconButton } from "./ui";
import { say } from "../kit/lib/words";

export function ZoomControl({ zoom, setZoom }: Pick<DocZoom, "zoom" | "setZoom">) {
  const closer = zoomStep(zoom, 1);
  const farther = zoomStep(zoom, -1);
  return (
    <div className="flex items-center" role="group" aria-label={say("Zoom")}>
      <IconButton
        label={say("Zoom out")}
        // Not `disabled`: at the last step that would take the focus from the button just pressed.
        aria-disabled={farther === undefined}
        onClick={() => farther !== undefined && setZoom(farther)}
      >
        −
      </IconButton>
      <button
        type="button"
        onClick={() => setZoom(1)}
        title={say("Back to 100%")}
        className="min-h-[var(--tap-min,24px)] w-12 text-center text-xs tabular-nums text-ink3 hover:text-ink"
      >
        {Math.round(zoom * 100)}%
      </button>
      <IconButton
        label={say("Zoom in")}
        aria-disabled={closer === undefined}
        onClick={() => closer !== undefined && setZoom(closer)}
      >
        +
      </IconButton>
    </div>
  );
}
