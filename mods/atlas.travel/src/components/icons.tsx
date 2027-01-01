// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The small pictures of the page, each beside the words for what it shows or in a button that has a name.

import type { ReactNode } from "react";
import type { Means } from "../trips/types";

function Icon({ children, className = "h-4 w-4" }: { children: ReactNode; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const PlusIcon = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);
export const MinusIcon = () => (
  <Icon>
    <path d="M5 12h14" />
  </Icon>
);
export const WholeIcon = () => (
  <Icon>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Icon>
);
export const BackIcon = () => (
  <Icon>
    <path d="M15 5l-7 7 7 7" />
  </Icon>
);
export const TickIcon = ({ className }: { className?: string }) => (
  <Icon className={className}>
    <path d="M5 13l4.5 4.5L19 7" />
  </Icon>
);
export const BedIcon = ({ className }: { className?: string }) => (
  <Icon className={className}>
    <path d="M3 6v13M3 16h18M21 19v-6a3 3 0 0 0-3-3h-7v6M7 12.5a1.8 1.8 0 1 0 0-.01" />
  </Icon>
);
export const PenIcon = ({ className }: { className?: string }) => (
  <Icon className={className}>
    <path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19 4 20zM14 6.5L17.5 10" />
  </Icon>
);

const MEANS: Readonly<Record<Means, ReactNode>> = {
  flight: (
    <path d="M10.5 13.5L3 16v-2l7.5-5V4.5a1.5 1.5 0 0 1 3 0V9l7.5 5v2l-7.5-2.5V18l2.5 2v1.5L12 20.5l-4 1V20l2.5-2z" />
  ),
  train: (
    <path d="M7 3.5h10a2 2 0 0 1 2 2V15a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 15V5.5a2 2 0 0 1 2-2zM5 11h14M9 14.3h.01M15 14.3h.01M8.5 17.5L6 21M15.5 17.5L18 21" />
  ),
  coach: (
    <path d="M5.5 4h13A1.5 1.5 0 0 1 20 5.5V18H4V5.5A1.5 1.5 0 0 1 5.5 4zM4 12h16M7.5 15h.01M16.5 15h.01M6.5 18v2M17.5 18v2M12 4v8" />
  ),
  ferry: (
    <path d="M4 13.5l8-2.5 8 2.5-2 5M6 18.5l-2-5M7 12.3V7h10v5.3M12 7V3.5M3 20c1.5 1.3 3 1.3 4.5 0 1.5 1.3 3 1.3 4.5 0 1.5 1.3 3 1.3 4.5 0 1.5 1.3 3 1.3 4.5 0" />
  ),
  car: (
    <path d="M5 12l1.8-5A1.5 1.5 0 0 1 8.2 6h7.600a1.5 1.5 0 0 1 1.4 1L19 12M4 12h16v5.5H4zM7.5 15h.01M16.5 15h.01M6 17.5V19.5M18 17.5V19.5" />
  ),
};

export const MeansIcon = ({ by, className }: { by: Means; className?: string }) => (
  <Icon className={className}>{MEANS[by]}</Icon>
);
