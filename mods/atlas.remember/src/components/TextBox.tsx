// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A box for a few lines, as PM's own.

import type { ComponentPropsWithRef } from "react";

export const TextBox = (props: ComponentPropsWithRef<"textarea">) => (
  <textarea
    className="pm-input w-full resize-y rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2 outline-none placeholder:text-ink4 focus:border-accent-text"
    {...props}
  />
);
