// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Everything PM can do with a Gmail or Outlook mailbox, allowed with one page: file (Gmail), send, and make
// rules that run there. The other way is one page for each, as the person first wants it.

import { linkGoogleMail, linkOutlookMail } from "../../lib/ipc";
import { listed } from "../../lib/labelChangeWords";
import type { MailAccount } from "../../lib/types";

/** The two companies that ask for each. Apple's password allows it all, and at other
 *  servers only sending is asked for. */
export const asksForEach = (a: MailAccount): boolean =>
  a.provider === "gmail" || a.provider === "outlook";

/** What isn't allowed in it yet: "filing, sending and rules". Empty when nothing is left. */
export const notAllowedYet = (a: MailAccount): string =>
  asksForEach(a)
    ? listed(
        [
          a.provider === "gmail" && !a.can_file && "filing",
          !a.can_send && "sending",
          !a.can_rule && "rules",
        ].filter((w): w is string => w !== false),
      )
    : "";

/** Whether one page would save the person another: more than one thing is left. */
export const manyLeft = (a: MailAccount): boolean => / and /.test(notAllowedYet(a));

/** Ask for all of it, for an account PM has. */
export const allowWholeMail = (a: MailAccount): Promise<string> =>
  a.provider === "gmail"
    ? linkGoogleMail({ reconnect: a.owner, filing: true, sending: true, rules: true })
    : linkOutlookMail(a.owner, true, true);
