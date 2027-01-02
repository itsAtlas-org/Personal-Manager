// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A control under its label, with one line about it or what is wrong with it.

import { useId, type ReactNode } from "react";

export function Field({
  label,
  about,
  fault = null,
  children,
}: {
  label: string;
  about?: string;
  fault?: string | null;
  children: (field: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": boolean | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const line = fault ?? about;
  return (
    <div className="space-y-1">
      <label id={`${id}-label`} htmlFor={id} className="block text-xs font-medium text-ink2">
        {label}
      </label>
      {children({
        id,
        "aria-describedby": line === undefined ? undefined : `${id}-line`,
        "aria-invalid": fault === null ? undefined : true,
      })}
      {line !== undefined && (
        <p
          id={`${id}-line`}
          className={fault === null ? "text-xs text-ink3" : "text-xs text-st-due"}
        >
          {line}
        </p>
      )}
    </div>
  );
}
