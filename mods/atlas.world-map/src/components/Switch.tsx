// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A switch with its words beside it.

import { useId, type ReactNode } from "react";
import { Toggle } from "../../../../src/kit";

export function Switch({
  label,
  icon,
  checked,
  onChange,
}: {
  label: string;
  icon?: ReactNode;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const switchId = useId();
  return (
    <div className="flex items-center gap-2 text-xs text-ink2">
      {icon}
      <label id={`${switchId}-label`} htmlFor={switchId}>
        {label}
      </label>
      <Toggle
        id={switchId}
        aria-labelledby={`${switchId}-label`}
        checked={checked}
        onChange={onChange}
      />
    </div>
  );
}
