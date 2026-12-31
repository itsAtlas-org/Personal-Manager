// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A switch with its words beside it.

import { useId } from "react";
import { Toggle } from "../../../../src/kit";

export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const switchId = useId();
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-ink2">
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
