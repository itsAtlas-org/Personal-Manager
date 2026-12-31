// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The shared importance toggle (Documents + the project focus panel). Four explicit levels;
// untriaged (`null`) renders as no active segment — it's a distinct state, not a level.

import { IMPORTANCE_LEVELS, importanceWord } from "../lib/importance";
import type { Importance } from "../lib/types";
import { SegmentedControl, type SegOption } from "./ui";
import { say } from "../kit/lib/words";

const IMPORTANCE_OPTIONS: ReadonlyArray<SegOption<string>> = IMPORTANCE_LEVELS.map((level) => ({
  value: level,
  label: importanceWord(level),
}));

/** A segmented High / Medium / Low / Archive picker. An untriaged document (`value === null`)
 *  shows no active segment; choosing any level (incl. Archive) sets it explicitly. */
export function ImportancePicker({
  value,
  onChange,
}: {
  value: Importance;
  onChange: (value: Importance) => void;
}) {
  return (
    <SegmentedControl
      ariaLabel={say("Importance")}
      options={IMPORTANCE_OPTIONS}
      value={value ?? ""}
      onChange={(key) => onChange(key as Importance)}
      className="pm-importance capitalize"
    />
  );
}
