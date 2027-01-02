// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { say } from "../../kit/lib/words";
import { Button, Tooltip } from "../ui";

/** A voice, back and forth: talk with the assistant. */
function TalkIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      // As high as a line of the button beside it.
      className="h-5 w-5 shrink-0"
    >
      <path d="M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10.5v3" />
    </svg>
  );
}

/** Begins a live talk with the assistant, and ends it. */
export function TalkButton({ on, onPress }: { on: boolean; onPress: () => void }) {
  return (
    <Tooltip label={on ? say("End the live talk") : say("Live talk")}>
      <Button
        variant={on ? "primary" : "secondary"}
        aria-pressed={on}
        aria-label={say("Live talk")}
        onClick={onPress}
        data-help="focus-talk"
      >
        <TalkIcon />
      </Button>
    </Tooltip>
  );
}
