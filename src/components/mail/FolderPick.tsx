// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A folder to put mail in: the folders of mail like it come first.

import { foldersFor } from "../../lib/mail";
import type { MailFolder } from "../../lib/types";
import { Button, type ButtonSize } from "../ui";
import { FolderName } from "./FolderName";
import { NamePick, type Named } from "./NamePick";

export type PickedFolder = Named;

const WORDS = {
  panel: "Pick a folder",
  field: "Find or name a folder",
  list: "Folders",
  none: "No folders yet. Type a name to make one.",
};
/** Where PM can't make one. */
const ONLY_THERE = { ...WORDS, field: "Find a folder", none: "No folder has this name." };

interface Props {
  /** What the button says. */
  label: string;
  /** What it does, for a button whose words are only a folder's name. */
  ariaLabel?: string;
  folders: readonly MailFolder[];
  /** The folders of mail like it, the likeliest first. */
  likely?: readonly number[];
  size?: ButtonSize;
  disabled?: boolean;
  onPick: (folder: PickedFolder) => void;
  /** Make a folder, and give back its id. Left out where PM can't. */
  onMake?: (name: string) => Promise<number>;
}

export const FolderPick = (p: Props) => (
  <NamePick
    words={p.onMake ? WORDS : ONLY_THERE}
    fresh={(name) => `New folder ${name}`}
    all={p.folders}
    find={(typed) => foldersFor(p.folders, typed, p.likely)}
    draw={(name) => <FolderName name={name} />}
    onPick={p.onPick}
    onMake={p.onMake}
    trigger={({ open, toggle }) => (
      <Button
        type="button"
        size={p.size ?? "sm"}
        disabled={p.disabled}
        aria-expanded={open}
        aria-label={p.ariaLabel}
        onClick={toggle}
        className="max-w-full truncate"
      >
        {p.label}
      </Button>
    )}
  />
);
