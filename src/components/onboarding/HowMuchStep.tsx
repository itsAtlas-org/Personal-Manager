// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's first question: how much of it there is. The answer decides which screens follow
// (setupScreens.ts), and can be changed at the end.

import { useMoreLanguages } from "../../lib/moreLanguages";
import { LanguageChoice } from "../LanguageChoice";
import { radioKeys } from "../look/radioKeys";
import { Button } from "../ui";
import { SetupIcon, type SetupIconName } from "./setupIcons";
import { LEVELS, LEVEL_NAMES, type Level } from "./setupScreens";
import { say, sayCount } from "../../kit/lib/words";

const ICONS: Record<Level, SetupIconName> = {
  quick: "bolt",
  detailed: "sliders",
  everything: "layers",
};

export function HowMuchStep({
  again,
  level,
  onLevel,
  stepsOf,
  resume,
}: {
  again: boolean;
  level: Level;
  onLevel: (next: Level) => void;
  /** How many steps a level has. */
  stepsOf: (level: Level) => number;
  /** Where the last run was left, if it was. */
  resume: { name: string; go: () => void } | null;
}) {
  const lines: Record<Level, string> = {
    quick: again
      ? say("The look, your accounts and who does the thinking.")
      : say("The look, your accounts, who does the thinking and your vault."),
    detailed: say("Also reading, your assistant, your day and backups."),
    everything: say("Every choice there is in Settings, one screen at a time."),
  };
  const languages = useMoreLanguages();
  return (
    <div className="space-y-5">
      {languages && <LanguageChoice from={again ? "setup-again" : "first-setup"} />}
      <div
        role="radiogroup"
        aria-label={say("How much to set up")}
        onKeyDown={radioKeys(LEVELS, level, onLevel)}
        className="grid gap-4 sm:grid-cols-3"
      >
        {LEVELS.map((l) => {
          const on = l === level;
          return (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={LEVEL_NAMES[l]}
              aria-describedby={`setup-level-${l}`}
              tabIndex={on ? 0 : -1}
              onClick={() => onLevel(l)}
              className="setup-choice setup-thinker"
            >
              <span className="flex w-full items-start justify-between">
                <SetupIcon name={ICONS[l]} className="setup-thinker-icon" />
                <span aria-hidden className={on ? "text-lg font-semibold" : "invisible"}>
                  ✓
                </span>
              </span>
              <span className="mt-auto font-head text-xl font-semibold">{LEVEL_NAMES[l]}</span>
              <span id={`setup-level-${l}`} className="setup-thinker-line text-sm">
                <span className="block">{lines[l]}</span>
                <span className="mt-2 block font-num">
                  {sayCount(stepsOf(l), "{n} step", "{n} steps")}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {resume && (
        <p className="flex flex-wrap items-center gap-3 text-sm text-ink2">
          {say("You stopped at “{name}” last time.", { name: resume.name })}
          <Button variant="secondary" size="sm" onClick={resume.go}>
            {say("Go on from there")}
          </Button>
        </p>
      )}
    </div>
  );
}
