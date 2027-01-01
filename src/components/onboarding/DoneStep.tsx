// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's last page: the PM that was put together, with everything that was chosen for it, a card for each
// part. A press on a card goes back to its page.

import { useId } from "react";
import { SetupIcon, type SetupIconName } from "./setupIcons";
import { say } from "../../kit/lib/words";

export interface Chosen {
  /** The step it was chosen on. */
  step: string;
  icon: SetupIconName;
  name: string;
  /** The choice itself, large. */
  value: string;
  /** What else goes with it. */
  more?: string;
  /** A picture of the choice in place of its icon. */
  swatch?: readonly string[];
  /** There is something to see there, and nothing to choose. */
  look?: boolean;
}

export function DoneStep({
  chosen,
  disabled,
  onGo,
}: {
  chosen: readonly Chosen[];
  disabled: boolean;
  onGo: (step: string) => void;
}) {
  const id = useId();
  return (
    <ul className="setup-done">
      {chosen.map((c) => {
        const name = c.name.toLocaleLowerCase();
        return (
          <li key={c.step}>
            <button
              type="button"
              disabled={disabled}
              aria-label={c.look ? say("See {name}", { name }) : say("Change {name}", { name })}
              aria-describedby={`${id}-${c.step}`}
              onClick={() => onGo(c.step)}
              className="setup-done-card"
            >
              {c.swatch ? (
                <span aria-hidden className="setup-done-swatch">
                  {c.swatch.map((colour, i) => (
                    <i key={i} style={{ background: colour }} />
                  ))}
                </span>
              ) : (
                <SetupIcon name={c.icon} className="h-6 w-6 shrink-0 text-ink2" />
              )}
              <span id={`${id}-${c.step}`} className="min-w-0 flex-1">
                <span className="block text-xs text-ink3">{c.name}</span>
                <span className="block break-words font-head text-base font-semibold text-ink">
                  {c.value}
                </span>
                {c.more && <span className="block break-words text-xs text-ink3">{c.more}</span>}
              </span>
              <span aria-hidden className="setup-done-go text-xs text-accent-text">
                {c.look ? say("See") : say("Change")}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
