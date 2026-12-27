// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether the composer offers its Web button: there is a Brave key and Settings > Search has the switch
// on. And how it rests: off, or "auto" where the person lets PM decide. Settings is an overlay over a composer that stays mounted, so it says when it changed either
// (`announceWebSearchChanged`) and the composer asks again.
//
// This only decides what is SHOWN. Whether a message may search is asked again in Rust when it is sent
// (`websearch::for_message`), from the keychain and the store.

import { useEffect, useState } from "react";

import { webSearchState } from "./ipc";

export const WEB_SEARCH_EVENT = "pm:web-search-changed";

export function announceWebSearchChanged(): void {
  window.dispatchEvent(new Event(WEB_SEARCH_EVENT));
}

/** `null`: no Web button. Else what a message asks of the web when it isn't pressed. */
export function useWebSearchOffered(): "off" | "auto" | null {
  const [offered, setOffered] = useState<"off" | "auto" | null>(null);
  useEffect(() => {
    let live = true;
    // The latest question asked is the one whose answer counts: two changes close together may be
    // answered out of order.
    let asked = 0;
    const ask = () => {
      const mine = ++asked;
      webSearchState()
        .then((s) => {
          if (live && mine === asked)
            setOffered(s.key === "present" && s.enabled ? (s.auto ? "auto" : "off") : null);
        })
        .catch(() => {
          // Unknown is not offered: a toggle that can't be kept is worse than none.
          if (live && mine === asked) setOffered(null);
        });
    };
    ask();
    window.addEventListener(WEB_SEARCH_EVENT, ask);
    return () => {
      live = false;
      window.removeEventListener(WEB_SEARCH_EVENT, ask);
    };
  }, []);
  return offered;
}

/** Where a web source leads, or null for an address PM won't link to. Rust has checked it already
 *  (`websearch::safe_link`); this is the page's own check, because the row it comes from can have been
 *  written elsewhere: a restored backup, or somebody else sharing the vault. */
export function webSourceLink(address: string): { href: string; host: string } | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  return { href: url.href, host: url.host };
}
