// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM says of an edit that is on this computer and not where the document lives yet: in the editor, and in the
// reader.

import type { DocumentElsewhere, KeptState } from "../types";
import { say } from "../../kit/lib/words";

type Home = DocumentElsewhere["home"];

/** The place by its name. */
export const placeOf = (home: Home | undefined): string =>
  home === "one_drive" ? "OneDrive" : "Google Drive";

/** Whose it is. */
export const providerOf = (home: Home | undefined): string =>
  home === "one_drive" ? "Microsoft" : "Google";

function reason(why: KeptState["why"], home: Home | undefined): string {
  if (why === "gone") return say("the document isn’t there any more.");
  if (why === "not_allowed") return say("PM can’t change this document there any more.");
  if (why === "signed_out") {
    return say("{company} wants you to sign in again, in Settings › Connectors.", {
      company: providerOf(home),
    });
  }
  if (why === "disconnected") {
    return say("its {company} account isn’t connected any more.", { company: providerOf(home) });
  }
  return say("{place} didn’t take the edit.", { place: placeOf(home) });
}

export function keptWords({ state, why }: KeptState, home: Home | undefined): string {
  const place = placeOf(home);
  if (state === "waiting" && why === "in_use") {
    return say(
      "Saved on this computer. It isn’t in {place} yet: another app has the document open there. PM sends it once it is closed.",
      { place },
    );
  }
  if (state === "waiting") {
    return say("Saved on this computer. It isn’t in {place} yet: PM sends it as soon as it can.", {
      place,
    });
  }
  if (state === "asks") {
    return say(
      "Saved on this computer. It isn’t in {place} yet: the same was changed there, so you choose what stays.",
      { place },
    );
  }
  return say("Saved on this computer. It isn’t in {place}: {why}", {
    why: reason(why, home),
    place,
  });
}
