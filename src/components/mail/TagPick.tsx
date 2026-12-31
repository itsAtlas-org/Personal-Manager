// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's own tags, to put on a mail and take off again. They are PM's: no mailbox hears of them.

import type { MailTag } from "../../lib/types";
import { IconButton } from "../ui";
import { TagIcon } from "../ui/ActionIcons";
import { NamePick } from "./NamePick";
import { say } from "../../kit/lib/words";

const WORDS = {
  panel: say("Tags"),
  field: say("Find or name a tag"),
  list: say("Tags"),
  none: say("No tags yet. Type a name to make one."),
};

interface Props {
  tags: readonly MailTag[];
  /** The ones the mail has. */
  on: readonly MailTag[];
  onPut: (tag: MailTag, on: boolean) => void;
  /** Make a tag, and give back its id. */
  onMake: (name: string) => Promise<number>;
}

export function TagPick({ tags, on, onPut, onMake }: Props) {
  const chosen = new Set(on.map((t) => t.id));
  return (
    <NamePick
      words={WORDS}
      fresh={(name) => say("New tag {name}", { name })}
      all={tags}
      find={(typed) => tags.filter((t) => t.name.toLowerCase().includes(typed.toLowerCase()))}
      chosen={chosen}
      onPick={(tag) => onPut(tag, !chosen.has(tag.id))}
      onMake={onMake}
      trigger={({ open, toggle }) => (
        <IconButton label={say("Tags")} data-help="mail-tags" aria-expanded={open} onClick={toggle}>
          <TagIcon />
        </IconButton>
      )}
    />
  );
}
