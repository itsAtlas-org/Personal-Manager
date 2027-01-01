// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The little drawings on the connectors' pages, in the house idiom (24×24, stroke).

import type { ReactNode } from "react";

export function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const CalendarGlyph = () => (
  <Glyph>
    <path d="M4 6h16v15H4zM4 11h16M8 3v4M16 3v4" />
  </Glyph>
);
export const PeopleGlyph = () => (
  <Glyph>
    <path d="M9 4.3a3.75 3.75 0 1 0 0 7.5 3.75 3.75 0 0 0 0-7.5zM2.5 20.5c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.7a3.75 3.75 0 0 1 0 6.6M18 15c2.2.8 3.5 2.8 3.5 5.5" />
  </Glyph>
);
export const FilesGlyph = () => (
  <Glyph>
    <path d="M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6" />
  </Glyph>
);
export const MailGlyph = () => (
  <Glyph>
    <path d="M3 5.5h18v13H3zM3.5 6.5 12 13l8.5-6.5" />
  </Glyph>
);
export const HealthGlyph = () => (
  <Glyph>
    <path d="M12 20.5C6.5 16.5 3 13 3 9a4.7 4.7 0 0 1 9-2 4.7 4.7 0 0 1 9 2c0 4-3.5 7.5-9 11.5zM6.5 12H10l1.5-3 2 5 1.5-2h2.5" />
  </Glyph>
);
export const CloudGlyph = () => (
  <Glyph>
    <path d="M7 19a5 5 0 0 1-.5-10A6 6 0 0 1 18 10.5 4.3 4.3 0 0 1 17.5 19z" />
  </Glyph>
);
export const PersonGlyph = () => (
  <Glyph>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
  </Glyph>
);
export const PageGlyph = () => (
  <Glyph>
    <path d="M5 3.5h14v17H5zM8.5 8h7M8.5 12h7M8.5 16h4" />
  </Glyph>
);
export const FolderGlyph = () => (
  <Glyph>
    <path d="M3 6h6l2 3h10v10H3z" />
  </Glyph>
);
export const LinkGlyph = () => (
  <Glyph>
    <path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1" />
  </Glyph>
);
export const KeyGlyph = () => (
  <Glyph>
    <path d="M7.5 11a4.75 4.75 0 1 0 0 9.5 4.75 4.75 0 0 0 0-9.5zM11 12l9.5-9.5M16.5 6.5l3 3" />
  </Glyph>
);
