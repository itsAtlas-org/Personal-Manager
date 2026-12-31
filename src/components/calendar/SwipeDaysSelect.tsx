// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How many days one sideways swipe, or a press of ← or →, moves the day grids: the same list in the
// Calendar's Options and in Settings → General.

import type { ComponentProps } from "react";
import { SWIPE_DAYS_MAX, SWIPE_DAYS_MIN, type SwipeDays } from "../../lib/calendarPrefs";
import { Select } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

export function SwipeDaysSelect({
  value,
  onChange,
  ...rest
}: Omit<ComponentProps<typeof Select>, "value" | "onChange" | "children"> & {
  value: SwipeDays;
  onChange: (days: SwipeDays) => void;
}) {
  return (
    <Select
      {...rest}
      value={String(value)}
      onChange={(e) => {
        const raw = e.currentTarget.value;
        onChange(raw === "view" ? "view" : Number(raw));
      }}
    >
      {Array.from({ length: SWIPE_DAYS_MAX - SWIPE_DAYS_MIN + 1 }, (_, i) => {
        const n = SWIPE_DAYS_MIN + i;
        return (
          <option key={n} value={n}>
            {sayCount(n, "1 day", "{n} days")}
          </option>
        );
      })}
      <option value="view">{say("All the days on screen")}</option>
    </Select>
  );
}
