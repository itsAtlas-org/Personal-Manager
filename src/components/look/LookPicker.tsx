// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Choosing how PM looks: the one set of pickers, in setup and in Settings › Look.

import { ACCENTS, LOOK_NAMES, SYSTEMS, accentName, useTheme } from "../../theme";
import { SegmentedControl } from "../ui";

/** The seven looks, each shown as a small drawing of itself. */
export function LookPicker() {
  const { system, setSystem } = useTheme();
  return (
    <SegmentedControl
      ariaLabel="Look"
      value={system}
      onChange={setSystem}
      options={SYSTEMS.map((id) => ({ value: id, label: LOOK_NAMES[id].name }))}
    />
  );
}

/** The colour schemes of the look that is on. */
export function SchemePicker() {
  const { system, accent, setAccent } = useTheme();
  return (
    <SegmentedControl
      ariaLabel="Colours"
      value={accent}
      onChange={setAccent}
      options={ACCENTS[system].map((id) => ({ value: id, label: accentName(id) }))}
    />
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
