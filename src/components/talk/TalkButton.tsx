// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { say } from "../../kit/lib/words";
import { Button } from "../ui";

/** A voice, back and forth: talk with the assistant. */
export function TalkIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0"
    >
      <path d="M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10.5v3" />
    </svg>
  );
}

/** Begins a talk with the assistant, and ends it. */
export function TalkButton({ on, onPress }: { on: boolean; onPress: () => void }) {
  return (
    <Button
      variant={on ? "primary" : "secondary"}
      aria-pressed={on}
      title={on ? say("End the talk") : say("Talk with the assistant: speak, and it answers aloud")}
      onClick={onPress}
      data-help="focus-talk"
      className="inline-flex shrink-0 items-center gap-1.5"
    >
      <TalkIcon />
      {say("Talk")}
    </Button>
  );
}
