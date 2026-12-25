// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A link to a page outside PM. It is a real link, so it reads as one, its address shows and the
// right-click menu offers "Open link" and "Copy link", but only PM can open a page: every way of
// following it (a click, Enter, Ctrl or Shift with a click, the middle button) asks PM instead, and it
// can't be dragged, because a link dropped on a page navigates it.

import type { MouseEvent, ReactNode, Ref } from "react";
import { openLink } from "../lib/links";

export function OutLink({
  href,
  label,
  title,
  className,
  ref,
  children,
}: {
  href: string;
  /** What a screen reader says, when the words alone don't say where the link goes. */
  label?: string;
  title?: string;
  className: string;
  ref?: Ref<HTMLAnchorElement>;
  children: ReactNode;
}) {
  const open = (event: MouseEvent) => {
    event.preventDefault();
    openLink(href);
  };
  return (
    <a
      ref={ref}
      href={href}
      aria-label={label}
      title={title}
      className={className}
      draggable={false}
      onClick={open}
      onAuxClick={(event) => {
        // The middle button is 1. The right one is the menu's.
        if (event.button === 1) open(event);
      }}
    >
      {children}
    </a>
  );
}

/** The look of a small link in a line of quiet text. */
export const QUIET_LINK =
  "text-ink2 underline decoration-ink4 underline-offset-2 hover:text-accent-text hover:decoration-accent-text";
