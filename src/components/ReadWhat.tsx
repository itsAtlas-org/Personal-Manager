// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM reads of a drive: nothing, the folders somebody picks, or all of it. Three cards, one of them
// marked, so that nobody has thousands of files read because a fold went unseen.

import { useId, useState, type ReactNode } from "react";
import { cn } from "./ui";
import { say } from "../kit/lib/words";

export type Reads = "nothing" | "folders" | "all";

export function ReadWhat({
  label,
  reads,
  onChange,
  all,
  allLine,
  nothingLine,
  children,
}: {
  /** What the group is asked about, for a screen reader. */
  label: string;
  /** What is saved. "folders" with none picked yet reads nothing. */
  reads: Reads;
  onChange: (next: Reads) => void;
  /** What all of it is called, and what that means. */
  all: string;
  allLine: string;
  nothingLine: string;
  /** The folders, shown while they are what is read. */
  children: ReactNode;
}) {
  const id = useId();
  // A press on "folders" with none picked saves what "nothing" does, so the press itself is remembered.
  const [pressed, setPressed] = useState<Reads | null>(null);
  const shown = pressed === "folders" && reads !== "all" ? "folders" : reads;
  const choices: { value: Reads; name: string; line: string }[] = [
    { value: "nothing", name: say("Nothing for now"), line: nothingLine },
    {
      value: "folders",
      name: say("Folders I choose"),
      line: say("With everything inside them. Best for a full drive."),
    },
    { value: "all", name: all, line: allLine },
  ];
  return (
    <div>
      <div role="radiogroup" aria-label={label} className="read-what">
        {choices.map((c) => {
          const on = c.value === shown;
          return (
            <label key={c.value} className={cn("read-what-choice", on && "read-what-on")}>
              <input
                type="radio"
                name={id}
                checked={on}
                aria-label={c.name}
                aria-describedby={`${id}-${c.value}`}
                onChange={() => {
                  setPressed(c.value);
                  onChange(c.value);
                }}
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-ink">{c.name}</span>
                <span id={`${id}-${c.value}`} className="block text-xs text-ink3">
                  {c.line}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {shown === "folders" && <div className="mt-3">{children}</div>}
    </div>
  );
}
