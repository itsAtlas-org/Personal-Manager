// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the lists of Settings → Voice share: a speech model to choose, whoever runs it.

import type { ReactNode } from "react";

/** A speech model to choose: its name, what is worth knowing about it, and what can be done with it. */
export function ModelChoice({
  group,
  id,
  name,
  mark,
  explain,
  facts,
  about,
  chosen,
  onChoose,
  disabled,
  buttons,
  children,
}: {
  /** The name of the list's radio group. */
  group: string;
  id: string;
  name: string;
  /** Beside the name, such as "PM's choice". */
  mark?: ReactNode;
  explain?: ReactNode;
  /** One line: where it is, what it costs. */
  facts: ReactNode;
  about?: ReactNode;
  chosen: boolean;
  onChoose: () => void;
  disabled?: boolean;
  buttons?: ReactNode;
  children?: ReactNode;
}) {
  const input = `${group}-${id}`;
  return (
    <div className="rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-surface">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-2">
          <input
            id={input}
            type="radio"
            name={group}
            value={id}
            checked={chosen}
            disabled={disabled}
            onChange={onChoose}
            aria-describedby={`${input}-about`}
            className="mt-1 shrink-0"
          />
          <div className="min-w-0 text-sm leading-snug">
            <div className="flex flex-wrap items-center gap-x-2">
              <label htmlFor={input} className="cursor-pointer text-ink2">
                {name}
              </label>
              {mark && <span className="text-xs text-accent-text">{mark}</span>}
              {explain}
            </div>
            <div id={`${input}-about`} className="text-xs text-ink4">
              <p>{facts}</p>
              {about && <p className="max-w-prose">{about}</p>}
            </div>
          </div>
        </div>
        {buttons && <div className="flex flex-wrap justify-end gap-2">{buttons}</div>}
      </div>
      {children}
    </div>
  );
}

export function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="underline decoration-dotted underline-offset-2"
    >
      {children}
    </a>
  );
}
