// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Google Calendar on the page: what was changed there and waits for an answer, and the way to PM's own
// window, where the sync is turned on or off.

import { useId } from "react";
import { Button, Toggle } from "../../../../src/kit";
import type { Offer } from "../money/google";
import type { MoneyStore } from "../money/types";
import { useMoney } from "./useMoney";
import { say } from "../../../../src/kit/lib/words";

/** One subscription whose event was changed in Google Calendar. */
export function Changed({ offer, store }: { offer: Offer; store: MoneyStore }) {
  const { sub, said, draft, over } = offer;
  const what =
    over === "gone"
      ? [say("Its event was deleted there.")]
      : [
          ...(over === "ends" ? [say("Its event has a last day there.")] : []),
          ...said.map((s) => `${s}.`),
        ];
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-ink3">
        <h3 className="break-words font-head text-base font-semibold text-ink">{sub.name}</h3>
        {what.map((line) => (
          <p key={line} className="break-words">
            {line}
          </p>
        ))}
      </div>
      <div className="flex shrink-0 flex-wrap gap-1">
        {draft !== null && (
          <Button
            size="sm"
            variant="primary"
            aria-label={say("Use this for {name}", { name: sub.name })}
            onClick={() => store.takeChange(sub.id, draft)}
          >
            {say("Use this")}
          </Button>
        )}
        {over !== null && (
          <Button
            size="sm"
            aria-label={say("Mark {name} as stopped too", { name: sub.name })}
            onClick={() => store.stop(sub.id)}
          >
            {say("Mark stopped")}
          </Button>
        )}
        <Button
          size="sm"
          variant="tertiary"
          aria-label={
            over === "gone"
              ? say("Put {name} back", { name: sub.name })
              : say("Keep mine for {name}", { name: sub.name })
          }
          onClick={() => store.keepMine(sub.id)}
        >
          {over === "gone" ? say("Put it back") : say("Keep mine")}
        </Button>
      </div>
    </li>
  );
}

/** Where the dates are, and the way to have them in Google Calendar too. */
export function WhereTheyAre({ store }: { store: MoneyStore }) {
  const { google, amounts } = useMoney(store);
  const id = useId();
  const amountsId = useId();
  return (
    <section aria-labelledby={id} data-help="finances-google" className="space-y-2">
      <h2
        id={id}
        className="pm-h2 border-b border-rule pb-2 font-head text-xl font-semibold text-ink"
      >
        {say("On your calendar")}
      </h2>
      <p className="max-w-prose text-sm leading-relaxed text-ink3">
        {google.on
          ? say("These dates are on PM's Calendar, and PM keeps them in Google Calendar for you.")
          : say(
              "These dates are on PM's Calendar only. PM can keep them in Google Calendar too, so they are on your phone. It shows you what it would write first.",
            )}
      </p>
      {google.problem && (
        <p className="text-sm text-st-due">
          {say("Google Calendar isn't up to date. PM's window says why.")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Button size="sm" onClick={() => store.openGoogle()}>
          {google.on ? "Google Calendar" : say("Set up Google Calendar")}
        </Button>
        <div className="flex items-center gap-2 text-sm text-ink2">
          <Toggle
            aria-labelledby={amountsId}
            checked={!amounts}
            onChange={(left) => store.setAmounts(!left)}
          />
          <span id={amountsId}>{say("Leave the amounts out there")}</span>
        </div>
      </div>
    </section>
  );
}
