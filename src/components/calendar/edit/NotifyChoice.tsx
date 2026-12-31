// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Google Calendar's "Send update emails to guests?", in PM's words (#884, C12): who would get what,
// then Send or Don't send, with nothing picked until the user picks (R9: no default, every time).
// One component for the one-off prompt (`NotifyPrompt`), the delete and the which-occurrences dialog
// (`SaveChoicesDialog`); the caller keeps the answer and decides when it's needed. Where it differs
// from Google's (C12 spec §0.5): two radios with the counts and what each does, not three buttons.
// Outlook emails the guests whatever an app asks, so there it says who hears and offers no choice:
// the dialog's own button is the yes, and Cancel or Back the no (#1490).

import { useEffect, useId } from "react";
import {
  dontSendDetail,
  guestLines,
  notifyQuestion,
  outlookEmailsDetail,
  outlookTells,
  sendDetail,
  type NotifyKind,
} from "../../../lib/calendarEdit/guests";
import type { GuestNotice, Notify, SeriesScope } from "../../../lib/types";
import { RadioChoice } from "../../ui";
import { useService } from "./service";
import { say } from "../../../kit/lib/words";

interface Props {
  /** Who Google would email with Send. */
  notice: GuestNotice;
  kind: NotifyKind;
  /** The occurrences chosen, for a repeating event. */
  scope: SeriesScope | null;
  /** The address Google sends from (the account). */
  from: string | null;
  /** The answer so far: null until the user picks. */
  value: Notify | null;
  onChange: (n: Notify) => void;
  disabled: boolean;
  /** The question as the legend, or only for screen readers when a dialog title already asks it. */
  legend: "shown" | "hidden";
}

export function NotifyChoice({
  notice,
  kind,
  scope,
  from,
  value,
  onChange,
  disabled,
  legend,
}: Props) {
  // Its own radio group: two of these mounted at once never share a name or an id (C12 critique
  // C1, C2-L4).
  const id = useId();
  const { outlook, say: worded } = useService();
  const lines = guestLines(notice, scope, kind).map(worded);
  useEffect(() => {
    if (outlook && value === null) onChange("all");
  }, [outlook, value, onChange]);
  const linesId = `${id}-lines`;
  return (
    <fieldset className="mt-3" aria-describedby={lines.length > 0 ? linesId : undefined}>
      <legend className={legend === "shown" ? "text-sm text-ink2" : "sr-only"}>
        {outlook ? outlookTells(notice, kind) : notifyQuestion(notice, kind)}
      </legend>
      {lines.length > 0 && (
        <div id={linesId}>
          {lines.map((line) => (
            <p key={line} className="text-xs text-ink3">
              {line}
            </p>
          ))}
        </div>
      )}
      {outlook ? (
        <p className="mt-1 text-xs text-ink3">{outlookEmailsDetail(from)}</p>
      ) : (
        <div className="mt-1">
          <RadioChoice
            name={`guest-notify-${id}`}
            value="all"
            current={value}
            onSelect={onChange}
            label={say("Send")}
            detail={sendDetail(from)}
            disabled={disabled}
          />
          <RadioChoice
            name={`guest-notify-${id}`}
            value="none"
            current={value}
            onSelect={onChange}
            label={say("Don't send")}
            detail={dontSendDetail(kind)}
            disabled={disabled}
          />
        </div>
      )}
    </fieldset>
  );
}
