// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opens a link from one document to another (`documentLinks.ts`), in whatever window it was clicked.

import { documentByLink } from "./ipc";
import { dismissLinkFailure, showLinkFailure } from "./linkFailure";
import { openTarget, TARGET_PREFIX } from "./targets";
import { say } from "../kit/lib/words";

/** Open the document behind such a link. One that is gone is said, as with any link that didn't open. */
export async function openDocumentLink(name: string): Promise<void> {
  dismissLinkFailure();
  try {
    const id = await documentByLink(name);
    if (id === null)
      showLinkFailure(
        say("This document isn’t in PM any more. You may have deleted it, or it never came over."),
      );
    else openTarget(`${TARGET_PREFIX}document/${id}`);
  } catch {
    showLinkFailure(say("PM couldn't open that."));
  }
}
