// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was typed in the document editor and not saved, over the list of documents (#1137). PM keeps it until
// it is saved or thrown away here or in the editor.

import { useState } from "react";

import { forgetDraft, openDraft } from "../../lib/docEditor/shown";
import { useDrafts } from "../../lib/docEditor/drafts";
import { formatDateTime } from "../../lib/format";
import type { DocumentDraftListed } from "../../lib/types";
import { Button, ConfirmDialog } from "../ui";
import { say } from "../../kit/lib/words";

/** More than these are behind "Show all". */
const FIRST = 3;

export function UnsavedTexts() {
  const drafts = useDrafts();
  const [all, setAll] = useState(false);
  const [discarding, setDiscarding] = useState<DocumentDraftListed | null>(null);
  if (drafts.length === 0) return null;
  const shown = all ? drafts : drafts.slice(0, FIRST);
  return (
    <section
      aria-label={say("Not saved yet")}
      data-help="documents-unsaved"
      className="mb-4 rounded-[var(--radius)] border border-border bg-surface px-4 py-3"
    >
      <h2 className="text-sm font-semibold text-ink">{say("Not saved yet")}</h2>
      <p className="text-xs text-ink3">
        {say("You typed this in the document editor. PM keeps it until you save it or discard it.")}
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {shown.map((d) => (
          <li key={d.id} className="flex items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 truncate text-ink" title={d.title}>
              {d.title}
            </span>
            <span className="shrink-0 text-xs text-ink3">{formatDateTime(d.typed_at)}</span>
            <Button
              variant="secondary"
              size="xs"
              aria-label={say("Open “{title}”", { title: d.title })}
              onClick={() => void openDraft(d)}
            >
              {say("Open")}
            </Button>
            <Button
              variant="tertiary"
              size="xs"
              aria-label={say("Discard what you typed in “{title}”", { title: d.title })}
              onClick={() => setDiscarding(d)}
            >
              {say("Discard…")}
            </Button>
          </li>
        ))}
      </ul>
      {drafts.length > FIRST && !all && (
        <Button variant="tertiary" size="xs" className="mt-1" onClick={() => setAll(true)}>
          {say("Show all {n}", { n: drafts.length })}
        </Button>
      )}
      <ConfirmDialog
        open={discarding != null}
        title={say("Discard what you typed?")}
        confirmLabel={say("Discard")}
        cancelLabel={say("Keep it")}
        danger
        initialFocus="cancel"
        onConfirm={() => {
          if (discarding) void forgetDraft(discarding.id);
          setDiscarding(null);
        }}
        onClose={() => setDiscarding(null)}
      >
        {discarding?.document_id == null
          ? say("“{title}” was never saved, so nothing is left of it after this.", {
              title: discarding?.title ?? "",
            })
          : say("“{title}” stays as it was last saved. What you typed after that is lost.", {
              title: discarding.title,
            })}
      </ConfirmDialog>
    </section>
  );
}
