// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An event's title with the people on it as links to their records (`titleParts`, `reminderParts`).

import type { TitlePart } from "../../../lib/eventPeople";
import { say } from "../../../kit/lib/words";

export function NamedTitle({
  parts,
  onOpenPerson,
}: {
  parts: readonly TitlePart[];
  onOpenPerson?: (uid: string) => void;
}) {
  return parts.map(({ text, person }, i) =>
    person && onOpenPerson ? (
      <button
        key={i}
        type="button"
        onClick={() => onOpenPerson(person.uid)}
        title={say("Open {name}", { name: person.name })}
        className="inline text-left text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent-text"
      >
        {text}
      </button>
    ) : (
      <span key={i}>{text}</span>
    ),
  );
}
