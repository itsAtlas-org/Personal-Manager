// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was chosen on setup's screens of Settings, in words, for its last page. Read when that page opens:
// a part PM can't read then is left out, not guessed.

import { useEffect, useState } from "react";
import { appLockStatus, assistantState } from "../../lib/ipc";
import { formatClock, formatNumber } from "../../lib/format";
import { zoneOption } from "../../lib/zoneLabel";
import { deviceTimeZoneOrNull, useOptionalUserTime, useTheme } from "../../theme";
import type { Corners, Depth, FontChoice, FontScale, Motion } from "../../theme";
import type { AssistantSwitches } from "../../lib/types";
import { say, sayAs, sayCommas } from "../../kit/lib/words";
import type { Chosen } from "./DoneStep";

type Part = Omit<Chosen, "step">;

const FONTS: Record<FontChoice, string> = {
  theme: say("The look’s own font"),
  serif: say("Serif"),
  mono: say("Mono"),
  system: say("System"),
  atkinson: say("Atkinson"),
};
const SIZES: Record<FontScale, string> = {
  small: say("Small text"),
  default: say("Default text size"),
  large: say("Large text"),
  xlarge: say("XL text"),
};
const LEVELS: Record<Depth, string> = {
  min: say("Glance"),
  standard: sayAs("level", "Day"),
  power: say("Everything"),
};
const CORNERS: Record<Corners, string> = {
  theme: say("The look’s own corners"),
  square: say("Square corners"),
  soft: say("Soft corners"),
  round: say("Round corners"),
};
const MOTIONS: Record<Motion, string> = {
  full: say("Full motion"),
  calm: say("Calm motion"),
  off: say("No motion"),
};

export function useChoices(on: boolean) {
  const look = useTheme();
  const time = useOptionalUserTime();
  const [assistant, setAssistant] = useState<AssistantSwitches | null>(null);
  const [lock, setLock] = useState<boolean | null>(null);
  useEffect(() => {
    if (!on) return;
    let here = true;
    assistantState()
      .then((now) => here && setAssistant(now))
      .catch(() => {});
    appLockStatus()
      .then((now) => here && setLock(now.enabled))
      .catch(() => {});
    return () => {
      here = false;
    };
  }, [on]);

  const reading: Part[] = [
    {
      icon: "file",
      name: say("Reading"),
      value: FONTS[look.font],
      more: sayCommas(
        [
          SIZES[look.fontScale],
          look.contrast === "high" && say("High contrast"),
          look.density === "comfortable" && say("Large buttons"),
          look.colorblind && say("Colour-blind-safe palette"),
        ].filter(Boolean),
      ),
    },
  ];
  const feel: Part[] = [
    {
      icon: "sliders",
      name: say("Feel"),
      value: look.hasLevels ? LEVELS[look.depthPref] : LOOK_ONLY,
      more: sayCommas([CORNERS[look.corners], MOTIONS[look.motion]]),
    },
  ];
  const helper: Part[] = assistant
    ? [
        {
          icon: "bolt",
          name: say("Assistant"),
          value: assistant.on ? say("On") : say("Off"),
          more: assistant.on
            ? assistant.contacts
              ? say("It can see your contacts")
              : say("It can’t see your contacts")
            : undefined,
        },
      ]
    : [];
  const zone = time?.timeZone ?? deviceTimeZoneOrNull();
  const day: Part[] = [
    {
      icon: "calendar",
      name: say("Your day"),
      value: zone ? zoneOption(zone).label : say("This computer’s time"),
      more: `${formatClock(new Date())} · ${formatNumber(1234.5)}`,
    },
  ];
  const safety: Part[] =
    lock === null
      ? []
      : [
          {
            icon: "key",
            name: say("Opening PM"),
            value: lock ? say("Locked") : say("No lock"),
            more: lock ? say("PM asks who you are when it opens") : undefined,
          },
        ];
  return { reading, feel, assistant: helper, day, lock: safety };
}

const LOOK_ONLY = say("Plain has no levels");
