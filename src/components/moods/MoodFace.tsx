// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The five moods as faces. The mouth says which one it is, so nobody has to tell two colours apart, and the wash
// behind it is the Calendar's (`theme/moodTint.ts`): the lowest is the palest and never red. Drawn in the ink of
// what is around it.

import { moodTint } from "../../theme/moodTint";
import { cn } from "../ui";

const MOUTHS = [
  "M8 17.2c1-2.4 2.4-3.4 4-3.4s3 1 4 3.4",
  "M8.4 16.4c1-1.2 2.2-1.7 3.6-1.7s2.6.5 3.6 1.7",
  "M8.4 15.6h7.2",
  "M8.2 14.8c1 1.4 2.3 2 3.8 2s2.8-.6 3.8-2",
  "M7.4 13.8h9.2c-.3 2.8-2.1 4.4-4.6 4.4s-4.3-1.6-4.6-4.4z",
] as const;

/** `mood` may lie between two steps, as a day's average does. */
export function MoodFace({ mood, className }: { mood: number; className?: string }) {
  const step = Math.min(5, Math.max(1, Math.round(mood)));
  return (
    <svg
      aria-hidden
      data-face={step}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0 text-ink", className)}
    >
      <circle cx="12" cy="12" r="10.6" strokeWidth={1.2} style={{ fill: moodTint(mood) }} />
      <path d="M8.8 9.4v.9M15.2 9.4v.9" strokeWidth={2} />
      <path d={MOUTHS[step - 1]} />
    </svg>
  );
}
