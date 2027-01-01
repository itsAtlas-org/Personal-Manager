// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The example Focus page beside every screen of setup that changes how PM looks, reads or feels, so each
// choice is seen on a page like the ones it is for.

import { LOOK_NAMES, MODE_WORDS, accentName, useTheme } from "../../theme";
import { say } from "../../kit/lib/words";
import { ExampleFocus } from "../look/ExampleFocus";
import { LookAbout } from "../look/LookPicker";

export function LookExample() {
  const { system, accent, mode, depth, motion, reduceMotion, glow, ripples } = useTheme();
  const answers = motion === "full" && !reduceMotion && (glow || ripples);
  return (
    <figure className="setup-example min-w-0">
      {/* Opened again for another look, level or motion, so that how PM's things appear is seen too. */}
      <ExampleFocus
        key={`${system} ${depth} ${motion}`}
        label={say("An example Focus page in {name}, {accent}, {mode}", {
          name: LOOK_NAMES[system].name,
          accent: accentName(accent),
          mode: MODE_WORDS[mode],
        })}
      />
      <figcaption className="mt-3 px-1 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-head font-semibold text-ink">{LOOK_NAMES[system].name}</span>
          <LookAbout />
        </div>
        {answers && (
          <p className="mt-1 text-xs text-ink3">
            {say("Move the pointer over it, and click: it answers as PM will.")}
          </p>
        )}
      </figcaption>
    </figure>
  );
}
