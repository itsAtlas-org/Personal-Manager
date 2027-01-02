// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Somebody's notes as they were formatted, on their record (#1725). Loaded only for notes that are. A
// block's Markdown can come from a contact file, so it is drawn by the one component for other people's
// Markdown, and only where it says the plain words beside it (lib/personNotes.ts).

import { blockNodes, blocksOf } from "../../lib/personNotes";
import { Markdown } from "../../lib/markdown";
import type { NoteBlock } from "../../lib/types";

interface Props {
  notes: string;
  blocks: readonly NoteBlock[];
}

export function FormattedNotes({ notes, blocks }: Props) {
  return (
    <div className="pm-notes">
      {blocksOf(notes, blocks).map((block, i) =>
        blockNodes(block) ? (
          <Markdown key={i}>{block.md!}</Markdown>
        ) : (
          <p key={i} className="whitespace-pre-wrap break-words text-sm text-ink2">
            {/* A blank line at the end of a run has no height of its own. */}
            {`${block.text}\n`}
          </p>
        ),
      )}
    </div>
  );
}
