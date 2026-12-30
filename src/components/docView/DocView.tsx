// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A document with its formatting, in the reader. What the file looks like is worked out by the document
// engine (`sidecar/pm_view.py`); this only draws it, with elements of its own.

import { memo } from "react";
import { pictureUrl, type DocView as View } from "../../lib/docView";
import { FlowView } from "./FlowView";
import { PagesView } from "./PagesView";
import { SheetsView } from "./SheetsView";
import { SlidesView } from "./SlidesView";

export const DocView = memo(function DocView({
  view,
  docId,
  title,
  zoom,
}: {
  view: View;
  docId: number;
  title: string;
  /** 1 is as wide as the reader. */
  zoom: number;
}) {
  switch (view.kind) {
    case "flow":
      return <FlowView doc={view} zoom={zoom} />;
    case "pages":
      return <PagesView doc={view} docId={docId} zoom={zoom} />;
    case "slides":
      return <SlidesView doc={view} zoom={zoom} />;
    case "sheets":
      return <SheetsView doc={view} zoom={zoom} title={title} />;
    case "image": {
      const url = pictureUrl(view);
      return url ? (
        <img
          src={url}
          alt={title}
          className="rounded-[var(--radius-sm)]"
          style={zoom === 1 ? { maxWidth: "100%" } : { width: `${zoom * 100}%`, maxWidth: "none" }}
        />
      ) : null;
    }
  }
});
