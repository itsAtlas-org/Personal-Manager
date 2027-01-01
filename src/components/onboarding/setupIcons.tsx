// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pictures of setup, in the house idiom (24×24, stroke, currentColor), and the round-cornered tile a
// picture sits on. They sit beside their name, so they are hidden from a screen reader.

import type { ReactNode } from "react";

const PATHS = {
  calendar: (
    <>
      <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
      <path d="M3 10h18M8 2.5v4M16 2.5v4M8 14.5h.01M12 14.5h.01M16 14.5h.01" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3.75" />
      <path d="M2.5 20.5c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.7a3.75 3.75 0 0 1 0 6.6M18 15c2.2.8 3.5 2.8 3.5 5.5" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14.5" rx="2.5" />
      <path d="m3.75 7 8.25 6.25L20.25 7" />
    </>
  ),
  folder: (
    <path d="M3 18.5V5.5A1.5 1.5 0 0 1 4.5 4h4.7l2.3 2.75h8A1.5 1.5 0 0 1 21 8.25V18.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z" />
  ),
  file: <path d="M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6" />,
  link: (
    <path d="M10 13.5a4.5 4.5 0 0 0 6.8.5l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.7 1.7M14 10.5a4.5 4.5 0 0 0-6.8-.5l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.7-1.7" />
  ),
  google: <path d="M20.5 12.25H12.75M20.5 12.25a8.5 8.5 0 1 1-2.6-6.4" />,
  microsoft: <path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" strokeLinejoin="miter" />,
  cloud: <path d="M7 19a4.75 4.75 0 0 1-.6-9.46 6 6 0 0 1 11.6 1.2A4.2 4.2 0 0 1 17.5 19z" />,
  computer: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M10 10h4v4h-4zM9.5 2.5V6M14.5 2.5V6M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5" />
    </>
  ),
  later: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5.25l3.25 2" />
    </>
  ),
  key: (
    <>
      <circle cx="7.5" cy="15.5" r="4.75" />
      <path d="m11 12 9.5-9.5M16.5 6.5l3 3" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M2.5 12h2M19.5 12h2M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
    </>
  ),
  moon: <path d="M20.5 14A8.5 8.5 0 1 1 10 3.5 6.75 6.75 0 0 0 20.5 14z" />,
  screen: (
    <>
      <rect x="3" y="4" width="18" height="12.5" rx="2" />
      <path d="M8.5 20.5h7M12 16.5v4" />
    </>
  ),
  sunrise: (
    <path d="M12 2.5v6M9 5.25l3-2.75 3 2.75M6.5 17.5a5.5 5.5 0 0 1 11 0M2.5 17.5h19M4.3 10.8l1.4 1.4M19.7 10.8l-1.4 1.4M7 21h10" />
  ),
  bolt: <path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z" />,
  sliders: (
    <>
      <path d="M3 6.5h8M17 6.5h4M3 12h3M12 12h9M3 17.5h10M19 17.5h2" />
      <circle cx="14" cy="6.5" r="2.75" />
      <circle cx="9" cy="12" r="2.75" />
      <circle cx="16" cy="17.5" r="2.75" />
    </>
  ),
  layers: <path d="m12 3 9 5-9 5-9-5zM3 12.5l9 5 9-5M3 16.75l9 5 9-5" />,
} satisfies Record<string, ReactNode>;

export type SetupIconName = keyof typeof PATHS;

export function SetupIcon({ name, className }: { name: SetupIconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {PATHS[name]}
    </svg>
  );
}

/** A picture on its tile (`.setup-tile`, styles/setup.css). */
export function SetupTile({ name, large = false }: { name: SetupIconName; large?: boolean }) {
  return (
    <span className="setup-tile" data-large={large || undefined}>
      <SetupIcon name={name} className={large ? "h-7 w-7" : "h-5 w-5"} />
    </span>
  );
}
