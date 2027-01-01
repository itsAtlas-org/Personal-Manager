// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What can be done to the mails that are picked in the list, in the line over it: archive, delete, move to
// a folder, tag, mark read. Each is one press for all of them. Nothing here is for the mailbox but the first
// three, and Undo takes a press back whole.

import { archiveOf, filingFolders } from "../../lib/mail";
import { sharedTags } from "../../lib/mailStacks";
import type { MailAccount, MailExpected, MailFolder, MailRow, MailTag } from "../../lib/types";
import { Button, IconButton } from "../ui";
import { ArchiveIcon, BinIcon, ReadIcon, UnreadIcon } from "../ui/ActionIcons";
import { FolderPick, type PickedFolder } from "./FolderPick";
import { TagPick } from "./TagPick";
import { say } from "../../kit/lib/words";

interface Props {
  mails: readonly MailRow[];
  accounts: readonly MailAccount[];
  tags: readonly MailTag[];
  expected: Readonly<Record<number, MailExpected>>;
  /** What the folder is for that a mail lies in. */
  roleOf: (mail: MailRow) => MailFolder["role"] | undefined;
  /** Whether a mail lies where it can be moved from. */
  movable: (mail: MailRow) => boolean;
  /** Whether a mail can go to the bin of its account. */
  binnable: (mail: MailRow) => boolean;
  /** Not all that the list has is picked. */
  onAll?: () => void;
  onNone: () => void;
  onArchive: () => void;
  onBin: () => void;
  onMove: (folder: PickedFolder) => void;
  onMakeFolder: (sourceId: string, name: string) => Promise<number>;
  onTag: (tag: MailTag, on: boolean) => void;
  onMakeTag: (name: string) => Promise<number>;
  onRead: (read: boolean) => void;
  /** Take back the last press. A tag leaves the mails picked, so its note has no room over the list. */
  undo?: { of: string; key: string; press: () => void };
}

/** The folders PM expects these in, the one it expects most of them in first. */
function likelyFor(mails: readonly MailRow[], expected: Props["expected"]): number[] {
  const count = new Map<number, number>();
  for (const { id } of mails) {
    const { guess, likely = [] } = expected[id] ?? {};
    for (const folder of new Set([...(guess ? [guess.folder] : []), ...likely]))
      count.set(folder, (count.get(folder) ?? 0) + (folder === guess?.folder ? 2 : 1));
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([folder]) => folder);
}

export function MailPicked(p: Props) {
  const { mails } = p;
  const theirs = p.accounts.filter((a) => mails.some((m) => m.source_id === a.source_id));
  const account = theirs.length === 1 ? theirs[0] : undefined;
  const role = new Set(mails.map(p.roleOf));
  const away = (["junk", "trash", "drafts"] as const).some((r) => role.has(r));
  const cantFor = (can: (mail: MailRow) => boolean) =>
    !theirs.every((a) => a.can_file)
      ? say("PM can’t move mail in every account of these")
      : !mails.every(can)
        ? say("Some of these lie where PM doesn’t move mail from")
        : null;
  const cant = cantFor(p.movable);
  const cantBin = cantFor(p.binnable);
  const archives = role.size === 1 && role.has("inbox") && theirs.every(archiveOf);
  const inbox = role.has("inbox") ? undefined : account?.folders.find((f) => f.role === "inbox");
  const unread = mails.some((m) => m.unread);
  // One that was read at the server can't be made unread from here.
  const canUnread = mails.some((m) => !m.read_there);
  return (
    <div
      role="group"
      aria-label={say("Selected mail")}
      data-help="mail-select"
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5"
    >
      <IconButton label={say("Select none (Esc)")} onClick={p.onNone}>
        ×
      </IconButton>
      <span role="status" className="whitespace-nowrap text-xs font-semibold text-ink">
        {say("{n} selected", { n: mails.length })}
      </span>
      {p.onAll && (
        <Button
          size="xs"
          variant="tertiary"
          title={say("Select every mail the list has loaded, up to 500")}
          onClick={p.onAll}
        >
          {say("All")}
        </Button>
      )}
      {p.undo && (
        <Button
          size="xs"
          variant="tertiary"
          title={`${p.undo.of} ${say("Undo ({undokey})", { undokey: p.undo.key })}`}
          aria-keyshortcuts="Control+Z Meta+Z"
          className="underline"
          onClick={p.undo.press}
        >
          {say("Undo")}
        </Button>
      )}
      <span className="ml-auto flex items-center gap-1">
        <IconButton
          label={say("Archive")}
          title={cant ?? (archives ? say("Archive") : say("Only mail in an inbox can be archived"))}
          disabled={cant !== null || !archives}
          onClick={p.onArchive}
        >
          <ArchiveIcon />
        </IconButton>
        <IconButton
          data-help="mail-delete"
          label={say("Delete")}
          title={cantBin ?? say("Delete: into the bin")}
          disabled={cantBin !== null}
          onClick={p.onBin}
        >
          <BinIcon />
        </IconButton>
        <span
          title={
            cant ?? (account ? undefined : say("Select mail of one account to move it to a folder"))
          }
        >
          <FolderPick
            size="xs"
            label={say("Move")}
            ariaLabel={say("Move to a folder")}
            disabled={cant !== null || !account}
            folders={[...(inbox ? [inbox] : []), ...filingFolders(account)].filter(
              (f) => !mails.every((m) => m.folder === f.name),
            )}
            likely={likelyFor(mails, p.expected)}
            onPick={p.onMove}
            onMake={(name) => p.onMakeFolder(mails[0].source_id, name)}
          />
        </span>
        {!away && (
          <TagPick tags={p.tags} on={sharedTags(mails)} onPut={p.onTag} onMake={p.onMakeTag} />
        )}
        {(unread || canUnread) && (
          <IconButton
            label={unread ? say("Mark read") : say("Mark unread")}
            onClick={() => p.onRead(unread)}
          >
            {unread ? <ReadIcon /> : <UnreadIcon />}
          </IconButton>
        )}
      </span>
    </div>
  );
}
