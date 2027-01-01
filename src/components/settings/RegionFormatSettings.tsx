// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings, General, "Region format": one choice, with a line written the way it now is.

import { useSyncExternalStore } from "react";
import { dayInWords, formatClock, formatNumber } from "../../lib/format";
import {
  chooseRegionFormat,
  onRegionFormat,
  regionFormat,
  type RegionFormat,
} from "../../lib/regionFormat";
import { useRegionLocale } from "../../kit/lib/region";
import { Explain, SectionLabel, Select, SettingRow } from "../ui";
import { say } from "../../kit/lib/words";

/** In the order they are offered: the computer's own, then the ones PM's languages are written with. */
const REGIONS: { value: RegionFormat; label: string }[] = [
  { value: "computer", label: say("Same as this computer") },
  { value: "british", label: say("British") },
  { value: "american", label: say("American") },
  { value: "german", label: say("German, and much of Europe") },
  { value: "french", label: say("French") },
  { value: "swiss", label: say("Swiss") },
  { value: "indian", label: say("Indian, with lakh and crore") },
  { value: "chinese", label: say("Chinese, as in mainland China") },
];

/** An afternoon and a large number, so the clocks and the ways to part a number differ. */
const EXAMPLE = new Date(2026, 11, 31, 15, 30);

export function RegionFormatSettings() {
  const choice = useSyncExternalStore(onRegionFormat, regionFormat);
  useRegionLocale();
  return (
    <div
      id="sec-general-region"
      data-settings-section
      className="pm-set-section pm-set-rows"
      data-help="settings-region"
    >
      <SectionLabel
        explain={
          <Explain title={say("What does the region format change?")}>
            <p>
              {say(
                "The clock (15:30 or 3:30 PM), and how numbers and money are written, in PM and in its mods.",
              )}
            </p>
            <p>
              {say(
                "“Same as this computer” uses the format set in your computer’s own settings, or the British one when it doesn’t say.",
              )}
            </p>
            <p>
              {say(
                "Dates in numbers are always day, month, year. The names of months and weekdays are in PM’s language.",
              )}
            </p>
          </Explain>
        }
      >
        {say("Region format")}
      </SectionLabel>
      <SettingRow
        label={say("Times, numbers and money")}
        description={
          <span data-testid="region-example">
            {`${formatClock(EXAMPLE)} · ${dayInWords(EXAMPLE)} · ${formatNumber(1234567.5)}`}
          </span>
        }
      >
        {(a11y) => (
          <Select
            {...a11y}
            value={choice}
            onChange={(e) => chooseRegionFormat(e.currentTarget.value as RegionFormat)}
          >
            {REGIONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
        )}
      </SettingRow>
    </div>
  );
}
