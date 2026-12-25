// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A switch with its label and one line under it, used wherever the person turns something on or off.
// The label is the switch's own `<label>`, so a click on the words works too.

import { useId, type ReactNode } from "react";
import { Toggle } from "../../../../src/kit";

export function SwitchRow({
  label,
  about,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  /** Read out with the switch's name. What is only good to know goes in `children`. */
  about: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0 flex-1 space-y-1 text-sm leading-relaxed text-ink3">
        <label id={`${id}-label`} htmlFor={id} className="block break-words font-semibold text-ink">
          {label}
        </label>
        <p id={`${id}-about`}>{about}</p>
        {children}
      </div>
      <Toggle
        id={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-about`}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}
