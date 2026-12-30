// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/** A small accent dot marking a row worth visiting — quieter than a count, and carrying no number
 *  because there is nothing to count. */
export function AttentionDot({ label }: { label: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className="ml-2 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
    />
  );
}
