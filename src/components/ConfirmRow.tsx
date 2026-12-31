// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One line with its two answers beside it, or under it in a narrow window: what the Focus box asks before
// it does something (FocusBox.tsx, FocusAnswer.tsx).

import type { ReactNode } from "react";
import { Button } from "./ui";
import { say } from "../kit/lib/words";

export function ConfirmRow({
  prompt,
  yes,
  no = { label: say("Cancel") },
  onYes,
  onNo,
  busy = false,
  compact,
}: {
  prompt: ReactNode;
  yes: { label: string };
  /** With `equal`, two answers of the same weight and not one with a way out. */
  no?: { label: string; equal?: boolean; disabled?: boolean };
  onYes: () => void;
  onNo: () => void;
  busy?: boolean;
  compact: boolean;
}) {
  return (
    <div
      className={`mt-2 flex text-sm text-ink3 ${
        compact ? "flex-col gap-2" : "items-center justify-between gap-3"
      }`}
    >
      <span
        // In the briefing window at its smallest, a long title gives way to the two answers under it.
        className={`min-w-0 [overflow-wrap:anywhere] ${
          compact ? "[@media(max-height:16rem)]:line-clamp-2" : ""
        }`}
      >
        {prompt}
      </span>
      <span className="flex shrink-0 gap-2">
        <Button
          variant={no.equal ? "secondary" : "primary"}
          size="sm"
          onClick={onYes}
          disabled={busy}
        >
          {yes.label}
        </Button>
        <Button
          variant={no.equal ? "secondary" : "tertiary"}
          size="sm"
          onClick={onNo}
          disabled={busy || no.disabled}
        >
          {no.label}
        </Button>
      </span>
    </div>
  );
}
