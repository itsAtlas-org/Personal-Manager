// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The signs on the page's own buttons, and the pins. They draw nothing that isn't said in words beside them.

import type { ReactNode } from "react";
import { cn } from "../../../../src/kit";
import { PIN_HOLE, PIN_OUTLINE, type PinShape } from "../map/pinImage";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      {children}
    </svg>
  );
}

export const PlusIcon = () => (
  <Icon>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);

export const MinusIcon = () => (
  <Icon>
    <path d="M3 8h10" />
  </Icon>
);

/** An arrow up. */
export const NorthIcon = () => (
  <Icon>
    <path d="M8 13.5V3M4 7l4-4.5L12 7" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);

/** The pin of a place, as it stands on the map. */
export const PinIcon = ({ shape }: { shape: PinShape }) => (
  <svg
    viewBox="0 0 24 24"
    fill="currentColor"
    fillRule="evenodd"
    aria-hidden="true"
    className={cn("h-5 w-5 shrink-0", shape === "now" ? "text-st-quick" : "text-accent-text")}
  >
    <path d={PIN_OUTLINE[shape] + PIN_HOLE[shape]} />
  </svg>
);
