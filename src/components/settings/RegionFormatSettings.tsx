// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings, General, "Region format": one choice, with a line written the way it now is.

import { useSyncExternalStore } from "react";
import { dayInWords, formatClock, formatNumber } from "../../lib/format";
import { chooseRegionFormat, onRegionFormat, regionFormat } from "../../lib/regionFormat";
import { useRegionLocale } from "../../kit/lib/region";
import { Explain, SectionLabel, SegmentedControl, SettingRow } from "../ui";
import { say } from "../../kit/lib/words";

/** An afternoon, so the two clocks differ. */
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
                "The clock (15:30 or 3:30 PM), and how numbers, money, and the names of months and weekdays are written, in PM and in its mods.",
              )}
            </p>
            <p>
              {say(
                "“Same as this computer” uses the format set in your computer’s own settings, or the British one when it doesn’t say.",
              )}
            </p>
            <p>
              {say(
                "Dates in numbers are always day, month, year, and PM’s own words stay British.",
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
            {`${formatClock(EXAMPLE)} · ${dayInWords(EXAMPLE)} · ${formatNumber(1234.5)}`}
          </span>
        }
      >
        {(a11y) => (
          <SegmentedControl
            {...a11y}
            value={choice}
            onChange={chooseRegionFormat}
            options={[
              { value: "computer", label: say("Same as this computer") },
              { value: "british", label: say("British") },
              { value: "american", label: say("American") },
            ]}
          />
        )}
      </SettingRow>
    </div>
  );
}
