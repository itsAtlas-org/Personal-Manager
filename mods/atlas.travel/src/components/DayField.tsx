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
  onChange,
}: {
  label: string;
  value: Day | "";
  min?: Day;
  tried: boolean;
  about?: string;
  onChange: (day: Day | "") => void;
}) {
  const [refused, setRefused] = useState(false);
  const missing = tried && value === "";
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
          clearable={false}
          refused={refused || missing}
          describedBy={describedBy}
          onCommit={onChange}
          onReject={() => {
            setRefused(true);
            // What stood there before isn't what they mean now.
            onChange("");
          }}
          onAccept={() => setRefused(false)}
          className="w-full px-3 py-2 text-sm"
        />
      )}
    </Field>
  );
}
