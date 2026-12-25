// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's toolbar pictograms that components/ui/FormatIcons doesn't have, in the same
// style: `currentColor`, 16px. Decorative: each button carries its own name.

import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const UndoIcon = () => (
  <Icon>
    <path d="M8 5 4 9l4 4" />
    <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
  </Icon>
);

export const RedoIcon = () => (
  <Icon>
    <path d="m16 5 4 4-4 4" />
    <path d="M20 9H10a6 6 0 0 0 0 12h3" />
  </Icon>
);

export const CheckboxIcon = () => (
  <Icon>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <path d="m8 12 3 3 5-6" />
  </Icon>
);

export const QuoteIcon = () => (
  <Icon>
    <path d="M5 5v14" />
    <path d="M10 8h10" />
    <path d="M10 12h10" />
    <path d="M10 16h6" />
  </Icon>
);

/** Angle brackets: code inside a line. */
export const CodeIcon = () => (
  <Icon>
    <path d="m8 7-5 5 5 5" />
    <path d="m16 7 5 5-5 5" />
  </Icon>
);

/** The same in a box: a block of code. */
export const CodeBlockIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="m9 9-3 3 3 3" />
    <path d="m15 9 3 3-3 3" />
  </Icon>
);

export const TableIcon = () => (
  <Icon>
    <rect x="3" y="5" width="18" height="14" rx="1.5" />
    <path d="M3 10h18" />
    <path d="M12 5v14" />
  </Icon>
);

export const RuleIcon = () => (
  <Icon>
    <path d="M4 12h16" />
    <path d="M8 6h8" opacity={0.5} />
    <path d="M8 18h8" opacity={0.5} />
  </Icon>
);
