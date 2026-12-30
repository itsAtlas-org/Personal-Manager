// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The row of a mail being written that has its files (useDraftFiles.ts).

import { formatBytes } from "../../lib/format";
import type { MailDraftFile } from "../../lib/types";
import { Button, Callout, IconButton } from "../ui";
import type { useDraftFiles } from "./useDraftFiles";

export const FileWords = ({ file }: { file: Pick<MailDraftFile, "name" | "size"> }) => (
  <span className="break-all">
    {file.name} <span className="text-xs text-ink3">{formatBytes(file.size)}</span>
  </span>
);

export function DraftFiles({ along }: { along: ReturnType<typeof useDraftFiles> }) {
  const { files, left, getting, adding, failed, error } = along;
  const many = left === 1 ? "its file" : `its ${left} files`;
  return (
    <div className="flex flex-col items-start gap-2" data-help="mail-attach">
      {error !== null && <Callout as="p">{error}</Callout>}
      {files.length > 0 && (
        <ul aria-label="Files" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {files.map((f) => (
            <li
              key={f.id}
              className="flex max-w-full items-center gap-1 rounded-[var(--radius-sm)] border border-border2 py-0.5 pl-2.5 pr-0.5 text-sm text-ink2"
            >
              <FileWords file={f} />
              <IconButton label={`Leave out ${f.name}`} onClick={() => void along.drop(f.id)}>
                ×
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <div aria-live="polite" className="text-xs text-ink3">
        {getting ? (
          <>Getting {many}&hellip;</>
        ) : (
          left > 0 &&
          failed !== null && (
            <span className="flex flex-wrap items-center gap-2">
              PM couldn&rsquo;t get {many}, so {left === 1 ? "it doesn’t" : "they don’t"} go along.{" "}
              {failed}
              <Button size="xs" onClick={along.bring}>
                Try again
              </Button>
            </span>
          )
        )}
      </div>
      <Button size="xs" variant="tertiary" disabled={adding} onClick={() => void along.add()}>
        Attach files
      </Button>
    </div>
  );
}
