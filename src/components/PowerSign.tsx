// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// That PM saves power, in the title bar: the one place that is there on every tab. So nobody has to wonder
// why nothing moves or why mail comes later, and the way to change it is one press away.

import { powerSettings, usePowerSaving } from "../lib/powerSaving";
import { say } from "../kit/lib/words";
import { LeafIcon } from "./settings/tabIcons";
import { Tooltip, VisuallyHidden } from "./ui";

export function PowerSign() {
  const saver = usePowerSaving();
  const on = !!saver?.why;
  const open = powerSettings();
  const label =
    saver?.why === "battery"
      ? say("Saving power until you plug in")
      : say("Saving power until you switch it off");
  return (
    <>
      <VisuallyHidden role="status">{on ? label : ""}</VisuallyHidden>
      {on && (
        <Tooltip label={label} placement="below">
          {open ? (
            <button
              type="button"
              aria-label={say("Power settings")}
              onClick={open}
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-ink3 transition-colors hover:bg-surface hover:text-ink"
            >
              <LeafIcon className="h-3.5 w-3.5" />
            </button>
          ) : (
            <span className="flex h-6 w-6 items-center justify-center text-ink3">
              <LeafIcon className="h-3.5 w-3.5" />
            </span>
          )}
        </Tooltip>
      )}
    </>
  );
}
