// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who may read it: a model on this computer, and one on the internet only when the person says so.

import { Callout } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { NO_MODEL, PmError } from "../lib/pm";
import { Choice } from "./Choice";

export function OnlineChoice({
  online,
  onChange,
}: {
  online: boolean;
  onChange: (online: boolean) => void;
}) {
  return (
    <Choice
      kind="checkbox"
      checked={online}
      onChange={(event) => onChange(event.target.checked)}
      title={say("An online model may read it too")}
      about={say(
        "Without this, only a model on this computer gets it. With it, your Background model does, which may be a service on the internet.",
      )}
    />
  );
}

/** What went wrong, and what helps when this computer has no model. */
export function Refused({ error, online }: { error: PmError; online: boolean }) {
  return (
    <Callout tone="warning" size="md">
      <p>{error.message}</p>
      {error.code === NO_MODEL && !online && (
        <p>
          {say(
            "Or tick that an online model may read it too, if that is fine with you, and try again.",
          )}
        </p>
      )}
    </Callout>
  );
}

const UNKNOWN = say("Something went wrong in Remember. Try again.");
export const asPmError = (error: unknown): PmError =>
  error instanceof PmError ? error : new PmError(UNKNOWN);
