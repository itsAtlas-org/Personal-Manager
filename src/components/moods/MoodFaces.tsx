// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The five moods as buttons, the best first.

import { cn } from "../ui";
import { MoodFace } from "./MoodFace";

export function MoodFaces({
  words,
  picked,
  onPick,
  compact = false,
}: {
  /** The words for the steps 1 to 5. */
  words: readonly string[];
  picked: number | null;
  onPick: (step: number) => void;
  compact?: boolean;
}) {
  return (
    <div className={cn("grid grid-cols-5 gap-1.5", compact ? "max-w-md" : "max-w-xl")}>
      {[5, 4, 3, 2, 1].map((step) => (
        <button
          key={step}
          type="button"
          data-mood={step}
          aria-pressed={picked === step}
          onClick={() => onPick(step)}
          className={cn(
            "flex min-w-0 flex-col items-center rounded-[var(--radius)] border transition-colors hover:border-ink4",
            compact ? "gap-1 px-0.5 py-1.5" : "gap-1.5 px-1 py-2.5",
            picked === step ? "border-ink bg-surface" : "border-border",
          )}
        >
          <MoodFace mood={step} className={compact ? "size-7" : "size-10"} />
          <span className="w-full break-words text-center text-xs text-ink2">
            {words[step - 1]}
          </span>
        </button>
      ))}
    </div>
  );
}
