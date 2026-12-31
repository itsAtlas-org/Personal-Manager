// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One line to tick, or to choose out of a few: what it is, and a second line that says more.

export function Choice({
  kind,
  name,
  checked,
  title,
  about,
  onChange,
}: {
  kind: "radio" | "checkbox";
  /** Of the few that belong together. */
  name?: string;
  checked: boolean;
  title: string;
  about: string;
  onChange: () => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <input
        type={kind}
        name={name}
        checked={checked}
        onChange={onChange}
        className="mt-1 shrink-0 accent-[var(--accent)]"
      />
      <span className="min-w-0">
        <span className="block break-words text-ink">{title}</span>
        <span className="block break-words font-num text-xs text-ink3">{about}</span>
      </span>
    </label>
  );
}
