// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A part of the page with its heading, and the table that says what its chart says.

import { useId, type ReactNode } from "react";
import { say } from "../../../../src/kit/lib/words";

export function Card({
  title,
  help,
  beside,
  children,
}: {
  title: string;
  help: string;
  /** What stands at the other end of the heading's line. */
  beside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-help={help}
      className="min-w-0 space-y-3 rounded-[var(--radius)] border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="pm-h2 font-head text-base font-semibold text-ink">
          {title}
        </h2>
        {beside}
      </div>
      {children}
    </section>
  );
}

export function Table({
  name,
  heads,
  rows,
}: {
  name: string;
  heads: readonly string[];
  /** The first cell says which day or month it is. */
  rows: readonly { key: string; cells: readonly ReactNode[] }[];
}) {
  return (
    <div
      className="pm-scrollbars max-h-80 overflow-auto"
      tabIndex={0}
      role="group"
      aria-label={name}
    >
      <table className={`w-full text-left text-ink2 ${heads.length > 5 ? "text-xs" : "text-sm"}`}>
        <caption className="sr-only">{name}</caption>
        <thead>
          <tr className="text-xs text-ink3">
            {heads.map((head, i) => (
              <th
                key={head}
                scope="col"
                className={`py-1 font-medium ${i > 0 ? "pl-3 text-right" : ""}`}
              >
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {rows.map(({ key, cells: [first, ...rest] }) => (
            <tr key={key}>
              <th scope="row" className="whitespace-nowrap py-1 font-normal">
                {first}
              </th>
              {rest.map((cell, i) => (
                <td key={heads[i + 1]} className="whitespace-nowrap py-1 pl-3 text-right font-num">
                  {cell ?? <span className="sr-only">{say("Nothing known")}</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
