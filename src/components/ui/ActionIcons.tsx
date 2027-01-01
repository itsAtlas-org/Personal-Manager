// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Pictograms for icon-only action buttons. Hand-rolled in the house style (24x24 viewBox,
// stroke=currentColor, round caps) because no icon library is a dependency — see FormatIcons.tsx and
// settings/tabIcons.tsx. Decorative: the button around one carries the accessible name, so the SVGs
// are aria-hidden.

/** Two arrows chasing round a circle: Refresh. `spinning` turns it while the work runs, and not at
 *  all under reduced motion (the button's description still says it is refreshing). */
export function RefreshIcon({ spinning = false }: { spinning?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`h-3.5 w-3.5 ${spinning ? "animate-spin motion-reduce:animate-none" : ""}`}
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

/** A window with an arrow leaving its corner: Pop out, into a window of its own. */
export function PopOutIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-3.5 w-3.5"
    >
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
    </svg>
  );
}

// In the mod kit, for the split button there.
export { ChevronDownIcon } from "../../kit/ui/ChevronDownIcon";

/** A closed envelope with a dot on its corner: mark a mail unread. */
export function UnreadIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M14 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6" />
      <path d="m2.5 7.5 9.5 6 5-3.2" />
      <circle cx="19.5" cy="5.5" r="2.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** An open envelope: mark a mail read. */
export function ReadIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M3 9.5 12 3l9 6.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      <path d="m3.5 10 8.5 5.5 8.5-5.5" />
    </svg>
  );
}

/** Sheets on top of each other: the mails of one conversation in one row. */
export function StackIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="m12 3 9 5-9 5-9-5Z" />
      <path d="m3 12.5 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </svg>
  );
}

/** Lines of text: the words of a mail without its formatting. */
export function WordsIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h10" />
    </svg>
  );
}

/** A page with a picture and text: a mail as its sender made it. */
export function FormattedIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M7 7.5h4v4H7z" />
      <path d="M14.5 8H17" />
      <path d="M14.5 11H17" />
      <path d="M7 16h10" />
    </svg>
  );
}

/** A box with an arrow going in: put a mail away, out of the inbox. */
export function ArchiveIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
      <rect x="3" y="3" width="18" height="5" rx="1" />
      <path d="M12 11v6" />
      <path d="m9 14.5 3 3 3-3" />
    </svg>
  );
}

/** A bin with its lid: delete a mail. */
export function BinIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M4 6.5h16" />
      <path d="M9 6.5V4.8A1.8 1.8 0 0 1 10.8 3h2.4A1.8 1.8 0 0 1 15 4.8v1.7" />
      <path d="m6 6.5.8 12.6A2 2 0 0 0 8.8 21h6.4a2 2 0 0 0 2-1.9L18 6.5" />
      <path d="M10 11v5.5M14 11v5.5" />
    </svg>
  );
}

/** A luggage label: the person's own tags. */
export function TagIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M3 4v7.2a2 2 0 0 0 .6 1.4l8.3 8.3a2 2 0 0 0 2.8 0l6.2-6.2a2 2 0 0 0 0-2.8l-8.3-8.3A2 2 0 0 0 11.2 3H4a1 1 0 0 0-1 1Z" />
      <path d="M7.5 7.5h.01" />
    </svg>
  );
}

/** An i in a circle: what is known about this. */
export function InfoIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-3.5 w-3.5"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 7.5v.01" />
    </svg>
  );
}

/** Four corners, reaching outwards to grow or inwards to go back. */
export function GrowIcon({ back = false }: { back?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-3.5 w-3.5"
    >
      <path
        d={
          back ? "M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" : "M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6"
        }
      />
    </svg>
  );
}

/** An arrow back: answer a mail. */
export function ReplyIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="m9 7-6 5 6 5" />
      <path d="M3 12h11a6 6 0 0 1 6 6v1" />
    </svg>
  );
}

/** Two arrows back: answer everybody. */
export function ReplyAllIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="m7 7-5 5 5 5" />
      <path d="m13 7-5 5 5 5" />
      <path d="M8 12h7a6 6 0 0 1 6 6v1" />
    </svg>
  );
}

/** An arrow on: hand a mail on. */
export function ForwardIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="m15 7 6 5-6 5" />
      <path d="M21 12H10a6 6 0 0 0-6 6v1" />
    </svg>
  );
}
