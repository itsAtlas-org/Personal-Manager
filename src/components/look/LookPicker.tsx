// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Choosing how PM looks: the one set of pickers, in setup and in Settings → Look. Every choice applies
// at once, so the window itself is the large preview.

import type { CSSProperties } from "react";
import {
  ACCENTS,
  LOOK_NAMES,
  SYSTEMS,
  accentName,
  schemeSwatch,
  themeVars,
  useTheme,
} from "../../theme";
import type { Mode, System } from "../../theme";
import { SegmentedControl, cn } from "../ui";
import { radioKeys } from "./radioKeys";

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
        <span className="lp-title">Today</span>
        <span className="lp-hot" />
        <span className="lp-row" />
        <span className="lp-row" />
        <span className="lp-btn" />
      </span>
    </span>
  );
}

/** The seven looks, each shown as a small drawing of itself. */
export function LookPicker({ compact = false }: { compact?: boolean }) {
  const { system, setSystem, mode, accent } = useTheme();
  return (
    <div>
      <div
        role="radiogroup"
        aria-label="Look"
        onKeyDown={radioKeys(SYSTEMS, system, setSystem)}
        className={cn(
          "grid gap-3",
          compact
            ? "grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]"
            : "grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]",
        )}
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
      <p className="mt-2 text-sm text-ink3">
        {LOOK_NAMES[system].about}
        {system === "plain" &&
          " Plain has no levels: nothing sits on top of anything, and size alone shows what matters."}
      </p>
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
      aria-label="Colours"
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

/** Light, dark, as the computer is, or by sunrise and sunset. */
export function ModePicker() {
  const { modePref, setModePref } = useTheme();
  return (
    <SegmentedControl
      ariaLabel="Light or dark"
      value={modePref}
      onChange={setModePref}
      options={[
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
        { value: "system", label: "Computer" },
        { value: "auto", label: "Sunrise" },
      ]}
    />
  );
}
