// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document on screen as its file shows it, asked for when the reader comes to it and let go of when
// the reader leaves it.

import { useEffect, useState } from "react";
import { closeDocumentView, viewDocument } from "../../lib/ipc";
import { canDraw, type DocView } from "../../lib/docView";
import type { CopyInstead } from "../../lib/types";
import { say } from "../../kit/lib/words";

export interface Viewed {
  /** `none`: there is only the text. */
  state: "loading" | "ready" | "none";
  view: DocView | null;
  changed: boolean;
  /** Why there is only the text, when a person would wonder. */
  note: string | null;
  /** It is PM's copy, not what the source has now. */
  copy: CopyInstead | null;
  /** Instead of the document's own text. */
  text: string | null;
  failed: boolean;
}

const LOADING: Viewed = {
  state: "loading",
  view: null,
  changed: false,
  note: null,
  copy: null,
  text: null,
  failed: false,
};
const ONLY_TEXT: Viewed = { ...LOADING, state: "none" };

const FAILED = say("PM couldn't show this file with its formatting, so this is its text.");

/** `written` counts PM's own writes to the document: a new number asks again. Without a `file` behind it there
 *  is only its text, and nothing is asked or let go of: PM holds one file, and another reader may show it. */
export function useDocumentView(docId: number, written: number, file = true): Viewed {
  const key = `${docId}:${written}`;
  const [got, setGot] = useState<{ key: string; viewed: Viewed }>({ key: "", viewed: LOADING });
  useEffect(() => {
    if (!file) return;
    let gone = false;
    const answer = (viewed: Partial<Viewed>) => {
      if (!gone) setGot({ key, viewed: { ...LOADING, state: "none", ...viewed } });
    };
    viewDocument(docId)
      .then(({ view, changed, note, copy = null, text = null }) =>
        canDraw(view)
          ? answer({ state: "ready", view, changed: changed === true, copy })
          : answer({ note: note ?? null, copy, text }),
      )
      .catch(() => answer({ note: FAILED, failed: true }));
    return () => {
      gone = true;
    };
  }, [docId, key, file]);
  useEffect(() => {
    if (file) return () => void closeDocumentView().catch(() => {});
  }, [file]);
  if (!file) return ONLY_TEXT;
  return got.key === key ? got.viewed : LOADING;
}
