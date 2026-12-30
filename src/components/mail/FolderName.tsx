// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A folder's name where there is room for all of it: its own part first, and under it, smaller, the
// folders it stands in. Nothing is cut off, since what tells nested folders apart is at the end.

import { folderEnd, foldersAbove } from "../../lib/mailFolders";

export function FolderName({ name }: { name: string }) {
  const above = foldersAbove(name);
  return (
    <>
      <span className="block break-words">{folderEnd(name)}</span>
      {above && <span className="block break-words text-xs font-normal text-ink3">{above}</span>}
    </>
  );
}
