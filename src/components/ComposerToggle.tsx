// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each state carries its WHOLE class string: `cn` is a plain joiner, not tailwind-merge, so an
// "override" class appended for the on state would sit beside the off one and the stylesheet's order
// would pick the winner. The edge is `--ink4` in BOTH states — measured across every System × Mode ×
// Accent at both Contrast levels it clears 4.89:1 against `--bg`/`--panel`, while an accent-coloured
// edge falls to 1.36:1 on a pale accent. The dot, full or hollow, marks the state by shape, not by fill
// contrast, and is there in both so that a press moves nothing beside it.
const OFF_CLASS =
  "inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-ink4 px-2 py-1 text-xs text-ink3 transition-colors hover:text-ink";
const ON_CLASS =
  "inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-ink4 bg-accent px-2 py-1 text-xs text-accent-ink transition-colors";

/** An on/off button beside the message box (Thinking, Web). The word on it is its name and stays the
 *  same in both states; whether it is on is `aria-pressed`. */
export function ComposerToggle({
  on,
  label,
  title,
  helpId,
  onClick,
}: {
  on: boolean;
  label: string;
  title: string;
  helpId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      data-help={helpId}
      title={title}
      onClick={onClick}
      className={on ? ON_CLASS : OFF_CLASS}
    >
      <span
        aria-hidden
        className="h-1.5 w-1.5 shrink-0 rounded-full border border-current"
        style={on ? { background: "currentColor" } : undefined}
      />
      {label}
    </button>
  );
}
