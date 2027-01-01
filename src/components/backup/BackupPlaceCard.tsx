// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One place backups can go to, as a card of its own: its picture, its name, and whether it is in use. Google
// Drive, Proton Drive and a folder used to follow each other as plain text in one panel, and it was hard to
// see where one ended and the next began.
//
// The heading's nearest `<div>` is the whole card: the tests find a place's controls by walking up from its
// name, because each has its own "Disconnect".

import type { ReactNode } from "react";

import { CloudGlyph, FolderGlyph } from "../connectors/serviceIcons";
import { SectionLabel } from "../ui";
import { say } from "../../kit/lib/words";

export function BackupPlaceCard({
  name,
  kind,
  inUse,
  helpId,
  children,
}: {
  name: string;
  kind: "cloud" | "folder";
  /** Null while PM is finding out, or couldn't. */
  inUse: boolean | null;
  helpId?: string;
  children: ReactNode;
}) {
  return (
    <div className="backup-place" data-in-use={inUse || undefined} data-help={helpId}>
      <header className="flex items-center gap-3">
        <span aria-hidden className="pm-set-tile">
          {kind === "cloud" ? <CloudGlyph /> : <FolderGlyph />}
        </span>
        <span className="min-w-0 flex-1">
          <SectionLabel as="h3">{name}</SectionLabel>
          {inUse !== null && (
            <span className="block text-xs text-ink3">
              {inUse ? say("Backups can go here") : say("Not set up")}
            </span>
          )}
        </span>
      </header>
      {children}
    </div>
  );
}
