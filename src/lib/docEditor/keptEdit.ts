// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM says of an edit that is on this computer and not in Google Drive yet: in the editor, and in the
// reader.

import type { KeptState } from "../types";
import { say } from "../../kit/lib/words";

const WHY: Record<NonNullable<KeptState["why"]>, string> = {
  gone: say("the document isn’t there any more."),
  not_allowed: say("PM can’t change this document there any more."),
  signed_out: say("Google wants you to sign in again, in Settings › Connectors."),
  refused: say("Google Drive didn’t take the edit."),
};

export function keptWords({ state, why }: KeptState): string {
  if (state === "waiting") {
    return say(
      "Saved on this computer. It isn’t in Google Drive yet: PM sends it as soon as it can.",
    );
  }
  if (state === "asks") {
    return say(
      "Saved on this computer. It isn’t in Google Drive yet: the same was changed there, so you choose what stays.",
    );
  }
  return say("Saved on this computer. It isn’t in Google Drive: {why}", {
    why: WHY[why ?? "refused"],
  });
}
