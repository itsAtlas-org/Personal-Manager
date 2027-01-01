// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Disconnecting Google Drive or OneDrive: PM's own documents that stay in step with files of the account
// can stay without it, or go with it. Asked in each dialog that disconnects, and only when there are any.

import { useEffect, useState } from "react";
import { deletePartedDocuments, documentsPartedBy } from "../lib/ipc";
import { announceLeft } from "../lib/documentWrites";
import type { PartedDocument } from "../lib/types";
import { Callout, RadioChoice } from "./ui";
import { formatNumber } from "../lib/format";
import { say, sayCount } from "../kit/lib/words";

export interface Parting {
  docs: PartedDocument[];
  /** PM doesn't know yet whether there is something to ask: the dialog waits with its button. */
  looking: boolean;
  /** It couldn't find out. Nothing is deleted then. */
  error: string | null;
  choice: "keep" | "delete";
  choose: (to: "keep" | "delete") => void;
  /** Call it once the account is out: what was chosen for the documents that were shown. */
  settle: () => Promise<void>;
}

/** `account`: what is about to be disconnected, as `documentsPartedBy` takes it. Null while nothing is. */
export function useParting(account: string | null): Parting {
  const [found, setFound] = useState<{
    account: string;
    docs: PartedDocument[];
    error: string | null;
  } | null>(null);
  const [choice, setChoice] = useState<"keep" | "delete">("keep");
  useEffect(() => {
    setFound(null);
    setChoice("keep");
    if (account == null) return;
    let gone = false;
    const take = (docs: PartedDocument[], error: string | null) => {
      if (!gone) setFound({ account, docs, error });
    };
    documentsPartedBy(account).then(
      (docs) => take(docs, null),
      (e: unknown) => take([], String(e)),
    );
    return () => {
      gone = true;
    };
  }, [account]);
  const now = found?.account === account ? found : null;
  const docs = now?.docs ?? [];
  return {
    docs,
    looking: account != null && now == null,
    error: now?.error ?? null,
    choice,
    choose: setChoice,
    settle: async () => {
      try {
        if (choice === "delete" && docs.length > 0) {
          await deletePartedDocuments(docs.map((doc) => doc.id));
        }
      } finally {
        // Also when none was concerned: the files PM indexed from the account have left too.
        announceLeft();
      }
    },
  };
}

/** The question, in the body of the dialog. Nothing when no document is concerned. */
export function PartedDocuments({ of, place }: { of: Parting; place: string }) {
  const { docs, error, choice, choose } = of;
  if (error) {
    return (
      <Callout className="mt-3" body="ink">
        {say(
          "PM couldn’t see whether documents of its own stay in step with files there ({error}). If there are any, they stay in PM.",
          { error },
        )}
      </Callout>
    );
  }
  if (docs.length === 0) return null;
  const count = { count: formatNumber(docs.length), place };
  const unsent = docs.filter((doc) => doc.unsent).length;
  return (
    <fieldset className="mt-3 border-t border-rule pt-3" data-help="document-parted">
      <legend className="sr-only">{say("What happens to your PM documents?")}</legend>
      <p className="text-ink2">
        {sayCount(
          docs.length,
          "{count} document of PM’s own stays in step with a file there:",
          "{count} documents of PM’s own stay in step with files there:",
          count,
        )}
      </p>
      <ul className="mt-1 max-h-28 list-disc overflow-y-auto pl-5 text-xs">
        {docs.map((doc) => (
          <li key={doc.id} className="break-words">
            {doc.title}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-col gap-1">
        <RadioChoice
          name="parted-documents"
          value="keep"
          current={choice}
          onSelect={choose}
          label={say("Keep them in PM")}
          detail={say(
            "They stay as your own documents and no longer follow the files. If you connect the account again, you can bring them in step again.",
          )}
          disabled={false}
        />
        <RadioChoice
          name="parted-documents"
          value="delete"
          current={choice}
          onSelect={choose}
          label={say("Delete them from PM too")}
          detail={say(
            "What is only in PM, such as pictures you added, is lost. The files in {place} stay as they are. This can’t be undone.",
            { place },
          )}
          note={
            unsent > 0
              ? sayCount(
                  unsent,
                  "{unsent} of them has changes that aren’t in {place} yet.",
                  "{unsent} of them have changes that aren’t in {place} yet.",
                  { unsent: formatNumber(unsent), place },
                )
              : undefined
          }
          disabled={false}
        />
      </div>
    </fieldset>
  );
}
