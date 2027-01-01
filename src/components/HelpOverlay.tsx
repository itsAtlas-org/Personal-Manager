// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";
import { HELP, useHelp, type HelpEntry } from "../lib/help";
import { useOfferHelpMode } from "../lib/helpMode";
import { Button } from "./ui";
import { say } from "../kit/lib/words";

/**
 * When help mode is on (Step 4b), this listens for the section the user is
 * hovering and shows its plain-language explanation in a fixed panel, plus a
 * small banner reminding them help mode is active. Sections opt in with a
 * `data-help="<id>"` attribute that maps to an entry in `HELP`. The class that
 * colours them (index.css) goes on the page itself, as a dialog is outside App.
 */
export function HelpOverlay() {
  const { enabled, setEnabled } = useHelp();
  const [entry, setEntry] = useState<HelpEntry | null>(null);
  useOfferHelpMode({ enabled, setEnabled });

  useEffect(() => {
    if (!enabled) return;
    const page = document.documentElement;
    page.classList.add("help-mode");
    return () => page.classList.remove("help-mode");
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setEntry(null);
      return;
    }
    function onOver(e: MouseEvent) {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const node = target.closest<HTMLElement>("[data-help]");
      const id = node?.dataset.help;
      setEntry(id && HELP[id] ? HELP[id] : null);
    }
    document.addEventListener("mouseover", onOver);
    return () => document.removeEventListener("mouseover", onOver);
  }, [enabled]);

  if (!enabled) return null;

  return (
    <>
      {/* Above Modal's z-50 scrim: help mode is usable *inside* a dialog too, and at z-40 its
          banner and card were painted behind one — invisible against an opaque dialog. */}
      <div className="pointer-events-none fixed left-1/2 top-3 z-[60] -translate-x-1/2 rounded-full border border-border2 bg-surface px-3 py-1 text-xs text-ink2 shadow-lg">
        {say("Help mode is on. Hover a highlighted area to see what it does.")}
      </div>

      {entry && (
        <div className="pm-paper pm-help-card pointer-events-none fixed bottom-4 left-1/2 z-[60] w-[28rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-[var(--radius)] border border-border2 bg-bg p-4 shadow-2xl">
          <p className="font-head text-sm font-semibold text-ink">{entry.title}</p>
          <p className="mt-1 text-sm leading-relaxed text-ink2">{entry.body}</p>
        </div>
      )}

      {/* A way out beside the title bar's, which a dialog can cover. */}
      <Button
        variant="secondary"
        size="sm"
        onClick={() => setEnabled(false)}
        className="fixed bottom-4 right-4 z-[60] shadow-lg"
      >
        {say("Exit help mode")}
      </Button>
    </>
  );
}
