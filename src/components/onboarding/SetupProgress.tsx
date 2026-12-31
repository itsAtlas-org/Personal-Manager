// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The bar on top of setup: a stretch for each chapter, as long as it has steps, filled as far as one has
// come. A chapter already reached can be gone back to.

import type { CSSProperties } from "react";
import { say } from "../../kit/lib/words";

export function SetupProgress({
  chapters,
  step,
  reached,
  onGo,
}: {
  chapters: readonly { name: string; steps: readonly string[] }[];
  /** The step on screen, or null before the first. */
  step: string | null;
  reached: (step: string) => boolean;
  onGo: (step: string) => void;
}) {
  const here = chapters.findIndex((c) => step !== null && c.steps.includes(step));
  return (
    <ol aria-label={say("Setup steps")} className="setup-bar">
      {chapters.map(({ name, steps }, i) => {
        const inside = i === here && step !== null ? steps.indexOf(step) + 1 : 0;
        const done = i < here ? steps.length : inside;
        return (
          <li
            key={name}
            aria-current={i === here ? "step" : undefined}
            style={{ "--steps": steps.length, "--done": done / steps.length } as CSSProperties}
          >
            <button
              type="button"
              disabled={step === steps[0] || !reached(steps[0])}
              onClick={() => onGo(steps[0])}
            >
              <span aria-hidden className="setup-bar-track" />
              <span className="setup-bar-name">{name}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
