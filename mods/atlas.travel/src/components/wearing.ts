// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colours and letters the page has now, as a canvas can take them, and when they change.

import { useEffect, useState } from "react";

export interface Wearing {
  /** A colour by the name of its token. */
  colour(token: string): string;
  /** Letters by theirs. */
  font(token: string): string;
}

/** What is worn where this element is. */
export function wearing(on: HTMLElement): Wearing {
  const styled = (name: "color" | "font-family", token: string): string => {
    const probe = document.createElement("span");
    on.append(probe);
    probe.style.setProperty(name, `var(${token})`);
    const found = getComputedStyle(probe).getPropertyValue(name);
    probe.remove();
    return found;
  };
  return {
    colour: (token) => styled("color", token),
    font: (token) => styled("font-family", token) || "sans-serif",
  };
}

/** A number that is another one after PM's look changed, or its letters came in: what is drawn by hand is drawn anew. */
export function useLook(): number {
  const [look, setLook] = useState(0);
  useEffect(() => {
    let gone = false;
    const again = () => {
      if (!gone) setLook((n) => n + 1);
    };
    const watch = new MutationObserver(again);
    watch.observe(document.documentElement, { attributes: true });
    // The page's own letters may still be on their way the first time.
    void document.fonts?.ready.then(again);
    return () => {
      gone = true;
      watch.disconnect();
    };
  }, []);
  return look;
}
