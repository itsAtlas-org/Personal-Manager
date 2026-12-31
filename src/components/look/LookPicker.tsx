// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Choosing how PM looks: the one set of pickers, in setup and in Settings → Look. Every choice applies
// at once, so the window itself is the large preview.

import type { CSSProperties } from "react";
import {
  ACCENTS,
  LOOK_NAMES,
  MODE_WORDS,
  SYSTEMS,
  accentName,
  schemeSwatch,
  themeVars,
  useTheme,
} from "../../theme";
import type { Mode, ModePref, System } from "../../theme";
import { SegmentedControl, cn } from "../ui";
import { SetupIcon, type SetupIconName } from "../onboarding/setupIcons";
import { radioKeys } from "./radioKeys";
import { formatClock } from "../../lib/format";
import { say } from "../../kit/lib/words";

/** A small drawing of a page in one look, made from that look's own tokens. The variables are set on
 *  the drawing alone, so seven looks can stand side by side; what a look does beyond colour and type is
 *  drawn in setup.css. */
function Preview({ system, mode, accent }: { system: System; mode: Mode; accent: string }) {
  return (
    <span
      aria-hidden
      className="look-preview"
      data-look={system}
      style={themeVars(system, mode, accent) as CSSProperties}
    >
      <span className="lp-side">
        <i className="lp-here" />
        <i />
        <i />
      </span>
      <span className="lp-page">
        <span className="lp-title">{say("Today")}</span>
        <span className="lp-hot" />
        <span className="lp-row" />
        <span className="lp-row" />
        <span className="lp-btn" />
      </span>
    </span>
  );
}

/** What the look that is on is, in a sentence. */
export function LookAbout({ className }: { className?: string }) {
  const { system } = useTheme();
  return (
    <p className={cn("text-sm text-ink2", className)}>
      {system === "plain"
        ? say("{about} It has no levels: size alone shows what matters.", {
            about: LOOK_NAMES[system].about,
          })
        : LOOK_NAMES[system].about}
    </p>
  );
}

/** The seven looks, each shown as a small drawing of itself. */
export function LookPicker() {
  const { system, setSystem, mode, accent } = useTheme();
  return (
    <div className="@container">
      <div
        role="radiogroup"
        aria-label={say("Look")}
        onKeyDown={radioKeys(SYSTEMS, system, setSystem)}
        className="grid grid-cols-2 gap-3 @md:grid-cols-4"
      >
        {SYSTEMS.map((id) => {
          const on = id === system;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={LOOK_NAMES[id].name}
              title={LOOK_NAMES[id].about}
              tabIndex={on ? 0 : -1}
              onClick={() => setSystem(id)}
              className="setup-choice flex flex-col gap-2 p-2 text-left"
            >
              <Preview system={id} mode={mode} accent={on ? accent : ACCENTS[id][0]} />
              <span className="flex items-center justify-between gap-1 px-1 text-sm font-medium text-ink">
                {LOOK_NAMES[id].name}
                <span aria-hidden className={on ? "text-accent-text" : "invisible"}>
                  ✓
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The colour schemes of the look that is on. */
export function SchemePicker({ compact = false }: { compact?: boolean }) {
  const { system, mode, accent, setAccent } = useTheme();
  const ids = ACCENTS[system];
  return (
    <div
      role="radiogroup"
      aria-label={say("Colours")}
      onKeyDown={radioKeys(ids, accent, setAccent)}
      className="flex flex-wrap gap-2"
    >
      {ids.map((id) => {
        const on = id === accent;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={accentName(id)}
            tabIndex={on ? 0 : -1}
            onClick={() => setAccent(id)}
            className={cn(
              "setup-choice flex min-h-[var(--tap-min,24px)] items-center gap-2 text-sm text-ink",
              compact ? "px-2 py-1" : "px-3 py-2",
            )}
          >
            <span aria-hidden className="flex">
              {schemeSwatch(system, mode, id).map((colour, i) => (
                <span
                  key={i}
                  className="-ml-1 h-4 w-4 rounded-full border border-ink4 first:ml-0"
                  style={{ background: colour }}
                />
              ))}
            </span>
            {accentName(id)}
            <span aria-hidden className={on ? "text-accent-text" : "invisible"}>
              ✓
            </span>
          </button>
        );
      })}
    </div>
  );
}

const MODES: { id: ModePref; name: string; icon: SetupIconName; line: string }[] = [
  { id: "light", name: say("Light"), icon: "sun", line: say("Always light") },
  { id: "dark", name: say("Dark"), icon: "moon", line: say("Always dark") },
  { id: "system", name: say("Computer"), icon: "screen", line: say("Follows your computer") },
  {
    id: "auto",
    name: say("Sunrise"),
    icon: "sunrise",
    line: say("Light by day, dark after sunset"),
  },
];
const MODE_IDS = MODES.map((m) => m.id);

/** The same four as {@link ModePicker}, each with what it does: setup's, where they are met first. */
export function ModeCards() {
  const { modePref, setModePref, mode, modeSource, modeNextChange, autoLocation } = useTheme();
  const other = mode === "dark" ? "light" : "dark";
  return (
    <div className="@container">
      <div
        role="radiogroup"
        aria-label={say("Light or dark")}
        onKeyDown={radioKeys(MODE_IDS, modePref, setModePref)}
        className="grid gap-2 @sm:grid-cols-2"
      >
        {MODES.map((m) => {
          const on = m.id === modePref;
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={m.name}
              aria-describedby={`look-mode-${m.id}`}
              tabIndex={on ? 0 : -1}
              onClick={() => setModePref(m.id)}
              className="setup-choice flex items-center gap-3 px-3 py-2 text-left text-sm"
            >
              <SetupIcon name={m.icon} className="h-5 w-5 shrink-0 text-ink2" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink">{m.name}</span>
                <span id={`look-mode-${m.id}`} className="block text-xs text-ink3">
                  {m.line}
                </span>
              </span>
              <span aria-hidden className={on ? "text-accent-text" : "invisible"}>
                ✓
              </span>
            </button>
          );
        })}
      </div>
      {(modePref === "system" || modePref === "auto") && (
        <p role="status" className="mt-2 text-xs text-ink3">
          {modePref === "system"
            ? say("Your computer is set to {mode} now.", { mode: MODE_WORDS[mode] })
            : ""}
          {modePref === "auto"
            ? modeSource === "auto"
              ? modeNextChange
                ? autoLocation.trim()
                  ? say(
                      "It is {mode} now, and {other} from {modeNextChange}. PM works it out on this computer, from the place you set.",
                      {
                        mode: MODE_WORDS[mode],
                        other: MODE_WORDS[other],
                        modeNextChange: formatClock(modeNextChange),
                      },
                    )
                  : say(
                      "It is {mode} now, and {other} from {modeNextChange}. PM works it out on this computer, from your time zone.",
                      {
                        mode: MODE_WORDS[mode],
                        other: MODE_WORDS[other],
                        modeNextChange: formatClock(modeNextChange),
                      },
                    )
                : autoLocation.trim()
                  ? say(
                      "It is {mode} now. PM works it out on this computer, from the place you set.",
                      { mode: MODE_WORDS[mode] },
                    )
                  : say(
                      "It is {mode} now. PM works it out on this computer, from your time zone.",
                      { mode: MODE_WORDS[mode] },
                    )
              : say("PM can’t tell where you are, so it follows your computer for now.")
            : ""}
        </p>
      )}
    </div>
  );
}

/** Light, dark, as the computer is, or by sunrise and sunset. */
export function ModePicker() {
  const { modePref, setModePref } = useTheme();
  return (
    <SegmentedControl
      ariaLabel={say("Light or dark")}
      value={modePref}
      onChange={setModePref}
      options={[
        { value: "light", label: say("Light") },
        { value: "dark", label: say("Dark") },
        { value: "system", label: say("Computer") },
        { value: "auto", label: say("Sunrise") },
      ]}
    />
  );
}
