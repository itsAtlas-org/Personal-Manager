// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a pill floats above the other windows while PM records, on the Meetings page: before a recording
// and during one.

import { useMeetingPill } from "../../lib/meetingPill";
import { Callout, SettingRow, Toggle } from "../ui";
import { say } from "../../kit/lib/words";

export function PillSwitches() {
  const { pill, choose, error } = useMeetingPill();
  if (!pill) return null;
  return (
    <>
      <SettingRow
        label={say("Show a floating pill while recording")}
        description={
          pill.stays
            ? say(
                "A small strip above your other windows, also in a call. It moves when PM hears something.",
              )
            : say(
                "A small strip that moves when PM hears something. Your desktop doesn’t let apps keep a window above the others. In GNOME you can: press Alt and Space in the pill, then choose “Always on Top”.",
              )
        }
      >
        {(a11y) => <Toggle {...a11y} checked={pill.on} onChange={(on) => choose({ on })} />}
      </SettingRow>
      {pill.on && (
        <SettingRow
          label={say("Show the words in it")}
          description={say(
            "As they are said. When you share your whole screen, the others see them too.",
          )}
        >
          {(a11y) => (
            <Toggle {...a11y} checked={pill.words} onChange={(words) => choose({ words })} />
          )}
        </SettingRow>
      )}
      {error && (
        <Callout tone="danger" size="sm" role="alert">
          {error}
        </Callout>
      )}
    </>
  );
}
