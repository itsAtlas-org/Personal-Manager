// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's toolbar pictograms that components/ui/FormatIcons doesn't have, in the same
// style: `currentColor`, 16px. Decorative: each button carries its own name.

import type { ReactNode } from "react";

import type { Side } from "../../lib/markdownTags";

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

/** The whole page, and back into a window. */
export const PlaceIcon = ({ page }: { page: boolean }) => (
  <Icon>
    {page ? (
      <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />
    ) : (
      <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
    )}
  </Icon>
);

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

/** An A over a bar in the colour words are given. */
export const TextColourIcon = ({ colour }: { colour: string }) => (
  <Icon>
    <path d="m7 15 5-11 5 11" />
    <path d="M9 11h6" />
    <path d="M4 20.5h16" stroke={colour} strokeWidth={4} strokeLinecap="butt" />
  </Icon>
);

/** A marker pen over a bar in its colour. */
export const HighlightIcon = ({ colour }: { colour: string }) => (
  <Icon>
    <path d="m9 11 6-7 5 4-6 7z" />
    <path d="m9 11-2 4 3 2 4-2" />
    <path d="M4 20.5h16" stroke={colour} strokeWidth={4} strokeLinecap="butt" />
  </Icon>
);

/** Four lines of text, set to a side. */
export const SideIcon = ({ side }: { side: "left" | Side }) => {
  const short = {
    left: "M4 {y}h9",
    center: "M7.5 {y}h9",
    right: "M11 {y}h9",
    justify: "M4 {y}h16",
  };
  const line = (y: number) => short[side].replace("{y}", String(y));
  return (
    <Icon>
      <path d="M4 5h16" />
      <path d={line(9.7)} />
      <path d="M4 14.3h16" />
      <path d={line(19)} />
    </Icon>
  );
};

/** Lines with an arrow: an item further in, or back out. */
export const IndentIcon = () => (
  <Icon>
    <path d="M4 5h16" />
    <path d="M12 12h8" />
    <path d="M4 19h16" />
    <path d="m4 9 3 3-3 3" />
  </Icon>
);
export const OutdentIcon = () => (
  <Icon>
    <path d="M4 5h16" />
    <path d="M12 12h8" />
    <path d="M4 19h16" />
    <path d="m7 9-3 3 3 3" />
  </Icon>
);

export const FindIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="6" />
    <path d="m16 16 4 4" />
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

export const PictureIcon = () => (
  <Icon>
    <rect x="3" y="5" width="18" height="14" rx="1.5" />
    <circle cx="8.5" cy="10" r="1.5" />
    <path d="m4 18 5.5-5 3.5 3 3-2.5 5 4.5" />
  </Icon>
);

export const RuleIcon = () => (
  <Icon>
    <path d="M4 12h16" />
    <path d="M8 6h8" opacity={0.5} />
    <path d="M8 18h8" opacity={0.5} />
  </Icon>
);
