// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The answers to choose from, one below the other, each with the key that chooses it. Once one is chosen, the right one
// says so, and a wrong one that was chosen says that too: in words, not by its colour alone.

import { cn } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";

export function Options({
  options,
  right,
  chosen,
  onChoose,
}: {
  options: readonly string[];
  right: string;
  chosen: string | null;
  onChoose: (option: string) => void;
}) {
  return (
    <ol className="space-y-2">
      {options.map((option, at) => {
        const verdict =
          chosen === null
            ? null
            : option === right
              ? say("Right")
              : option === chosen
                ? say("Not this one")
                : null;
        return (
          <li key={option}>
            <button
              type="button"
              disabled={chosen !== null}
              onClick={() => onChoose(option)}
              className={cn(
                "flex w-full min-w-0 items-baseline gap-3 rounded-[var(--radius-sm)] border px-3 py-2 text-left text-sm",
                chosen === null && "border-border bg-surface text-ink hover:border-accent-text",
                chosen !== null && option === right && "border-accent-text bg-accent-soft text-ink",
                chosen !== null && option !== right && "border-border text-ink3",
              )}
            >
              <span aria-hidden="true" className="shrink-0 font-num text-xs text-ink3">
                {at + 1}
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-line break-words">{option}</span>
              {verdict !== null && <span className="shrink-0 text-xs font-medium">{verdict}</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
