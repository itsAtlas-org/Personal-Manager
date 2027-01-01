// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Over a document of PM's own that stays in step with one in Google Drive or OneDrive: with which, whether
// PM can reach it, and what only PM's has.

import { formatWhen } from "../../lib/format";
import { placeOf, providerOf } from "../../lib/docEditor/keptEdit";
import type { DocumentElsewhere, LinkedTo } from "../../lib/types";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

function apart(why: NonNullable<LinkedTo["why"]>, home: DocumentElsewhere["home"]): string {
  const place = placeOf(home);
  if (why === "gone") {
    return say("The one in {place} isn’t there any more. This one is all yours.", { place });
  }
  if (why === "signed_out") {
    return say(
      "PM can’t reach the one in {place}: {company} wants you to sign in again, in Settings › Connectors.",
      { place, company: providerOf(home) },
    );
  }
  if (why === "disconnected") {
    return say(
      "This one is on its own: the {company} account with the one in {place} isn’t connected. Connect it again in Settings › Connectors, and they can be brought in step.",
      { place, company: providerOf(home) },
    );
  }
  if (why === "not_allowed") {
    return say("PM can’t change the one in {place} any more, so they aren’t in step now.", {
      place,
    });
  }
  return say("PM can’t bring this and the one in {place} in step right now. It tries again.", {
    place,
  });
}

export function OriginalNote({
  of: { kind, why, asks, looked_at, only_here },
  home,
  onFollow,
  onEnd,
}: {
  of: LinkedTo;
  home: DocumentElsewhere["home"];
  onFollow: () => void;
  onEnd: () => void;
}) {
  const place = placeOf(home);
  const only = [
    only_here.pictures > 0 && sayCount(only_here.pictures, "{n} picture", "{n} pictures"),
    only_here.lines > 0 && sayCount(only_here.lines, "{n} dividing line", "{n} dividing lines"),
  ].filter((part): part is string => part !== false);
  return (
    <div className="text-xs text-ink3" data-help="document-linked">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className={why && why !== "disconnected" ? "text-st-due" : undefined}>
          {why
            ? apart(why, home)
            : kind === "google_doc"
              ? say("Stays in step with the Google Doc in {place}.", { place })
              : say("Stays in step with the Word file in {place}.", { place })}
        </span>
        {looked_at && !why && (
          <span>{say("Last looked there {when}.", { when: formatWhen(looked_at) })}</span>
        )}
        {asks && (
          <button
            type="button"
            className="text-accent-text hover:brightness-110"
            onClick={onFollow}
          >
            {say("Let PM change it again…")}
          </button>
        )}
        <button type="button" className="text-accent-text hover:brightness-110" onClick={onEnd}>
          {say("End the link…")}
        </button>
      </p>
      {only.length > 0 && (
        <p className="mt-0.5">{say("Only in PM: {parts}.", { parts: sayCommas(only) })}</p>
      )}
    </div>
  );
}
