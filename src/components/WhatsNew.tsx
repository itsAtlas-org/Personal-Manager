// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { CHANGELOG } from "../lib/changelog";
import { formatDateOnly } from "../lib/format";
import { Dialog } from "./ui";
import { appLanguage, say } from "../kit/lib/words";

/**
 * "What's New" — the in-app changelog. Opened automatically once after an update
 * (App.tsx tracks the last version the user has seen) and any time from the
 * sidebar. `currentVersion` is highlighted as the version they're now running.
 */
export function WhatsNew({
  onClose,
  currentVersion,
}: {
  onClose: () => void;
  currentVersion: string | null;
}) {
  return (
    <Dialog
      open
      onClose={onClose}
      chrome="bar"
      title={say("What's New")}
      // Through the height seam, not `className`: passing a rival max-h-* alongside Modal's own left
      // both classes in the list and let stylesheet order pick — so this asked for 80vh and silently
      // got 85vh. The seam replaces the default outright.
      heightClassName="max-h-[80vh]"
    >
      {appLanguage() !== "en" && (
        <p className="mb-4 text-sm text-ink3">{say("These notes are written in English only.")}</p>
      )}
      {CHANGELOG.map((entry) => (
        <section
          key={entry.version}
          className="mb-6 border-b border-rule pb-6 last:mb-0 last:border-b-0 last:pb-0"
        >
          <div className="flex items-baseline gap-2">
            <h2 className="pm-h2">{say("Version {version}", { version: entry.version })}</h2>
            {entry.version === currentVersion && (
              <span className="rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 font-num text-[0.625rem] font-medium text-accent-text">
                {say("Current")}
              </span>
            )}
            {entry.release && (
              <span
                className="rounded-[var(--radius-sm)] bg-accent px-1.5 py-0.5 font-num text-[0.625rem] font-medium text-accent-ink"
                title={say("A tagged release — the version that shipped, not an interim dev build")}
              >
                {say("Release")}
              </span>
            )}
            <span className="ml-auto font-num text-xs text-ink3">{formatDateOnly(entry.date)}</span>
          </div>
          <ul className="mt-2 max-w-[65ch] space-y-2">
            {entry.highlights.map((h, i) => (
              <li key={i} className="flex gap-2 text-sm leading-relaxed text-ink2">
                <span className="select-none text-ink3">•</span>
                <span>{h}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Dialog>
  );
}
