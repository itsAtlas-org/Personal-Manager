// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// At the end of a record: who was merged into this person in the last 30 days, each with "Separate…",
// which asks first and says what goes back and what stays (#1725).

import { useState } from "react";
import type { MergedIn as Merged, Person } from "../../lib/types";
import { formatDate } from "../../lib/format";
import { Button, ConfirmDialog } from "../ui";
import { say } from "../../kit/lib/words";

interface Props {
  person: Person;
  /** Take this merge apart. Resolves once it has been tried. */
  onSeparate: (merge: Merged) => Promise<void>;
}

export function MergedIn({ person, onSeparate }: Props) {
  const [asking, setAsking] = useState<Merged | null>(null);
  const [busy, setBusy] = useState(false);
  const merged = person.merged ?? [];
  if (merged.length === 0) return null;
  return (
    <div data-help="people-merge" className="flex flex-col items-start gap-1">
      {merged.map((m) => {
        const words = say("{name} was merged into this person on {date}.", {
          name: m.name,
          date: formatDate(m.merged_at),
        });
        return (
          <p key={m.id} className="flex flex-wrap items-center gap-x-2 text-xs text-ink3">
            <span className="break-words">{words}</span>
            <Button
              variant="tertiary"
              size="xs"
              aria-label={say("Separate: {words}", { words })}
              onClick={() => setAsking(m)}
            >
              {say("Separate…")}
            </Button>
          </p>
        );
      })}
      <ConfirmDialog
        open={asking !== null}
        title={
          asking
            ? say("Separate {name} again?", { name: asking.name })
            : say("Separate them again?")
        }
        confirmLabel={say("Separate")}
        busy={busy}
        initialFocus="cancel"
        helpId="people-merge"
        onConfirm={() => {
          if (!asking) return;
          setBusy(true);
          void onSeparate(asking).finally(() => {
            setBusy(false);
            setAsking(null);
          });
        }}
        onClose={() => setAsking(null)}
      >
        <p className="mt-2 text-sm text-ink2">
          {say(
            "{name} comes back as they were before the merge, with their own details, labels, timeline and projects.",
            { name: asking?.name ?? "" },
          )}
        </p>
        <p className="mt-2 text-sm text-ink2">
          {say(
            "What you changed or added since stays with {displayName}. PM won't suggest the two as duplicates again.",
            { displayName: person.display_name },
          )}
        </p>
        {person.sources.length > 0 && (
          <p className="mt-2 text-sm text-ink2">
            {say(
              "Each linked contact goes back to the person it came with. Where PM sends changes, it is updated to match.",
            )}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
