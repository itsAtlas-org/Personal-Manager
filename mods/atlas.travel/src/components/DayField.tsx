// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A day under its label. What was typed and isn't a day is said, as the kit's field does everywhere in PM.

import { useState } from "react";
import { DateField } from "../../../../src/kit";
import type { Day } from "../trips/types";
import { Field } from "./Field";
import { say } from "../../../../src/kit/lib/words";

export function DayField({
  label,
  value,
  min,
  tried,
  about,
  optional = false,
  onRefused,
  onChange,
}: {
  label: string;
  value: Day | "";
  min?: Day;
  tried: boolean;
  about?: string;
  /** It can be left empty. */
  optional?: boolean;
  /** Told whether what stands there is a date, for a form that takes an empty one. */
  onRefused?: (refused: boolean) => void;
  onChange: (day: Day | "") => void;
}) {
  const [refused, setRefused] = useState(false);
  const missing = tried && !optional && value === "";
  const refuse = (is: boolean) => {
    setRefused(is);
    onRefused?.(is);
  };
  return (
    <Field
      label={label}
      about={about}
      fault={refused || missing ? say("Type a date, such as 14-02-2027.") : null}
    >
      {({ id, "aria-describedby": describedBy }) => (
        <DateField
          id={id}
          ariaLabel={label}
          value={value}
          min={min}
          clearable={optional}
          refused={refused || missing}
          describedBy={describedBy}
          onCommit={onChange}
          onReject={() => {
            refuse(true);
            // What stood there before isn't what they mean now.
            onChange("");
          }}
          onAccept={() => refuse(false)}
          className="w-full px-3 py-2 text-sm"
        />
      )}
    </Field>
  );
}
