// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The frame round everything that asks whether PM may change what it stores, or says that it did (#1713, I-58).
// It looks the same wherever it stands, in every look, and not by its colour alone: a strip on top with the drawer
// and the question, and a double line down the side (styles/change.css). Nothing a model wrote, a chat's answer
// above all, is drawn like this. Use it for nothing else, or it stops meaning anything.

import type { ReactNode, Ref } from "react";
import { VisuallyHidden } from "../ui";

export function ChangeFrame({
  title,
  name,
  done = false,
  busy,
  said = "",
  help,
  ref,
  children,
}: {
  /** "Save in PM?", or once it is done "Saved in PM". */
  title: string;
  /** What it is about: several can stand in one list, each with the same buttons. */
  name: string;
  done?: boolean;
  busy?: boolean;
  /** What a screen reader says by itself when this changes. */
  said?: string;
  help?: string;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      // The keyboard comes here after an answer, and never to a button.
      tabIndex={-1}
      className="pm-change"
      role="group"
      aria-label={`${title} ${name}`}
      aria-busy={busy}
      data-done={done || undefined}
      data-help={help}
    >
      <p className="pm-change-head">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 6h12v7.5H2zM3.5 6V3.5h9V6M6 9.5h4" />
        </svg>
        {title}
      </p>
      <div className="pm-change-body">{children}</div>
      <VisuallyHidden role="status">{said}</VisuallyHidden>
    </div>
  );
}
