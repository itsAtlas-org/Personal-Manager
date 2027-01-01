// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM would have the person look at twice in an open mail, in one quiet box above it with a line for
// each. It says what is so and leaves the rest to them: nothing is taken out of the mail or held back.

import { useId } from "react";
import { say } from "../../kit/lib/words";
import { Callout } from "../ui";

export function MailWarnings({ lines }: { lines: readonly string[] }) {
  const title = useId();
  if (lines.length === 0) return null;
  return (
    <Callout tone="warning" live body="ink" data-help="mail-warnings">
      <section aria-labelledby={title}>
        <p id={title} className="font-semibold">
          {say("Look twice")}
        </p>
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 [overflow-wrap:anywhere]">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </Callout>
  );
}
