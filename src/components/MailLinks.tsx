// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mails an answer was given (#1499), each a link that opens it in the Mail tab, or at Google where it
// is only there.

import { useState } from "react";
import { mailHref, onlineHref, openTarget } from "../lib/targets";
import type { LookedIn } from "../lib/types";
import { Button } from "./ui";
import { say } from "../kit/lib/words";

type Mail = LookedIn["mails"][number];

const hrefOf = (mail: Mail) =>
  mail.id !== null ? mailHref(mail.id) : mail.url !== null ? onlineHref(mail.url) : "";

/** As many as fit on a line or two. */
const AT_FIRST = 6;

export function MailLinks({ mails }: { mails: LookedIn["mails"] }) {
  const [all, setAll] = useState(false);
  const shown = all ? mails : mails.slice(0, AT_FIRST);
  const more = mails.length - shown.length;
  return (
    <ul className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5" aria-label={say("Mails")}>
      {shown.map((mail) => (
        <li key={hrefOf(mail)} className="min-w-0 max-w-64">
          <a
            href={hrefOf(mail)}
            title={mail.label}
            className="block truncate text-ink2 underline underline-offset-2 hover:text-ink"
            onClick={(e) => {
              e.preventDefault();
              openTarget(hrefOf(mail));
            }}
          >
            {mail.label}
          </a>
        </li>
      ))}
      {more > 0 && (
        <li>
          <Button variant="tertiary" size="sm" onClick={() => setAll(true)}>
            {say("{more} more", { more })}
          </Button>
        </li>
      )}
    </ul>
  );
}
