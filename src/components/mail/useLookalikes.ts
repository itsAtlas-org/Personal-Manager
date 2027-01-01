// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which sites in the open mail are written to be taken for another ("paypa1.com"). PM compares the letters
// on this computer (src-tauri/src/lookalike.rs). What the answer leaves out is warned of nowhere.

import { createContext, useEffect, useState } from "react";
import { say } from "../../kit/lib/words";
import { mailLookalikes } from "../../lib/ipc";

/** A site in the mail, and the one it looks like. */
export type Lookalikes = Readonly<Record<string, string>>;

const NONE: Lookalikes = {};

/** For a link's menu and the line under the page: read where it is needed, since a link is drawn deep in. */
export const LookalikesHere = createContext<Lookalikes>(NONE);

export function useLookalikes(sites: readonly string[]): Lookalikes {
  const [found, setFound] = useState(NONE);
  // The same sites are asked of once, however often the mail is drawn.
  const key = [...new Set(sites)].join(" ");
  useEffect(() => {
    let over = false;
    // What was found before stays until then: it names its sites, so it says nothing about others.
    if (key) {
      // A hint that can't be had is no reason to trouble anybody: the address still shows.
      mailLookalikes(key.split(" ")).then(
        (all) => over || setFound(all),
        () => {},
      );
    }
    return () => {
      over = true;
    };
  }, [key]);
  return found;
}

/** A mail made of false links says the same thing in each: this many are enough to be told. */
const MOST_LINKS = 3;

/** The lines about sites that look like another: the sender's first, then those the links go to. */
export function lookalikeLines(
  found: Lookalikes,
  from: string | null,
  links: readonly string[],
): string[] {
  const sender = from && found[from];
  const others = [...new Set(links)].filter((site) => found[site] && site !== from);
  return [
    ...(sender
      ? [
          say("This mail came from {site}. That looks like {real}, but isn’t.", {
            site: from,
            real: sender,
          }),
        ]
      : []),
    ...others.slice(0, MOST_LINKS).map((site) =>
      say("A link goes to {site}. That looks like {real}, but isn’t.", {
        site,
        real: found[site],
      }),
    ),
  ];
}
