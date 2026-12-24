// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a label is called on a chip and over the list of its people: its own name, with a label it is under in
// front where another has the same one (`chipNames`), cut short if it must be.

import type { PersonLabelRef } from "../../lib/types";

/** The name as it is drawn. Where it doesn't fit, what it is under is cut short first: its own name is what
 *  says which label it is. */
export function ShortLabelName({ name }: { name: string }) {
  const own = name.lastIndexOf("/");
  if (own <= 0) return <span className="min-w-0 truncate">{name}</span>;
  return (
    <span className="flex min-w-0">
      <span className="min-w-0 truncate">{name.slice(0, own)}</span>
      <span className="max-w-full shrink-0 truncate">{name.slice(own)}</span>
    </span>
  );
}

interface Props {
  label: PersonLabelRef;
  names: ReadonlyMap<number, string>;
}

/** The same for the record's chips and the list's heading, where a screen reader hears the whole path. What
 *  is around it (`relative`, with the whole path as its title) is the caller's. */
export function LabelChipName({ label, names }: Props) {
  // A label the list of labels hasn't caught up with yet goes by its whole name.
  const short = names.get(label.id) ?? label.name;
  // (One drawn in two parts is read out as one.)
  if (short === label.name && !short.includes("/")) return <ShortLabelName name={short} />;
  return (
    <>
      <span aria-hidden className="flex min-w-0">
        <ShortLabelName name={short} />
      </span>
      <span className="sr-only">{label.name}</span>
    </>
  );
}
