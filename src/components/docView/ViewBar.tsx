// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The row over a document in the reader: formatted or text, and how large.

import type { ReactNode } from "react";
import type { DocZoom } from "../../lib/docZoom";
import { SegmentedControl } from "../ui";
import { ZoomControl } from "../ZoomControl";

export type Shown = "formatted" | "text";

export function ViewBar({
  shown,
  photo,
  onShown,
  zoom,
  children,
}: {
  /** Absent when there is only the text. */
  shown?: Shown;
  /** A photo has no formatting to speak of. */
  photo: boolean;
  onShown: (shown: Shown) => void;
  zoom: DocZoom;
  children?: ReactNode;
}) {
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
      <ZoomControl zoom={zoom.zoom} setZoom={zoom.setZoom} />
      {children && <div className="ml-auto">{children}</div>}
    </div>
  );
}
