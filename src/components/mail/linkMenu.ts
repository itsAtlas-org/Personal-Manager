// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The right-click menu on a mail: Open and Copy for a web link, and the address for a mail link. PM's own
// answer to a right-click (kit/lib/contextMenu) listens on the document, and there a press in the mail's
// page (a shadow root, MailPage.tsx) looks as if it came from the box round it, so it sees no link.

import type { MouseEvent } from "react";
import {
  copyViaHost,
  keyboardAnchor,
  openContextMenu,
  wantsAppMenu,
  type MenuItem,
} from "../../lib/contextMenu";
import { mailAddressOf, misleads, siteOf } from "../../lib/mailPage";
import { shownMailAddress } from "../../kit/lib/linkAddress";
import { say } from "../../kit/lib/words";
import type { Lookalikes } from "./useLookalikes";

/** What to say before a link's address, if anything: that it is made to look like another's, or that its
 *  own words name another. */
export function linkWarning(words: string, to: string, found: Lookalikes): string | undefined {
  const site = siteOf(to);
  const real = site && found[site];
  if (real) return say("Looks like {real}, but isn’t:", { real });
  return misleads(words, to) ? say("Not where it says:") : undefined;
}

export function openLinkMenu(e: MouseEvent, found: Lookalikes): void {
  if (!wantsAppMenu(e)) return;
  // The Menu key asks at the element with focus, which from outside is the page's box: the link is in it.
  const focused = (e.target as Element).shadowRoot?.activeElement;
  const at = focused ?? (e.target as Element);
  const a = at.closest?.("a[href]");
  const address = mailAddressOf(a?.getAttribute("href"));
  const warning = a
    ? linkWarning(a.textContent ?? "", a.getAttribute("href") ?? "", found)
    : undefined;
  const own: MenuItem[] = address
    ? [
        {
          label: say("Copy email address"),
          goes: { host: shownMailAddress(address), rest: "", warning },
          onSelect: () => copyViaHost(address, say("Email address copied")),
        },
      ]
    : [];
  const { x, y } = focused
    ? keyboardAnchor(focused.getBoundingClientRect(), window.innerWidth, window.innerHeight)
    : { x: e.clientX, y: e.clientY };
  openContextMenu(
    { clientX: x, clientY: y, target: at, preventDefault: () => e.preventDefault() },
    a ? say("Link") : say("Menu"),
    own,
    {
      withFallback: true,
      linkWarning: warning,
    },
  );
}
