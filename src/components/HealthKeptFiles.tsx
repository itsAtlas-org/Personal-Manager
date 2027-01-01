// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The export files PM keeps (Settings → Connectors → Health files), because the person ticked that when adding
// them. Each can be saved as an ordinary file, read again for what a newer PM finds in it, or deleted.

import { save } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { deleteKeptHealthFile, readKeptHealthFile, saveKeptHealthFile } from "../lib/ipc";
import { formatBytes, formatWhen } from "../lib/format";
import { sourceName } from "../lib/health";
import type { HealthFile, KeptHealthFile } from "../lib/types";
import type { useBusyRun } from "../lib/useBusyRun";
import { say, sayCommas, sayList } from "../kit/lib/words";
import { Button, ConfirmDialog } from "./ui";

export function HealthKeptFiles({
  files,
  busy,
  run,
  onRead,
  onChanged,
}: {
  files: readonly KeptHealthFile[];
  busy: string | null;
  run: ReturnType<typeof useBusyRun>["run"];
  /** What a kept file held, read once more. */
  onRead: (found: HealthFile[]) => void;
  onChanged: () => Promise<void>;
}) {
  const [deleting, setDeleting] = useState<KeptHealthFile | null>(null);
  if (files.length === 0) return null;

  const saveAs = (file: KeptHealthFile) =>
    run("save", async () => {
      const path = await save({ defaultPath: file.name });
      if (path !== null) await saveKeptHealthFile(file.id, path);
    });
  const readAgain = (file: KeptHealthFile) =>
    run("again", async () => {
      onRead(await readKeptHealthFile(file.id));
      await onChanged();
    });
  const remove = (file: KeptHealthFile) =>
    run("delete", async () => {
      await deleteKeptHealthFile(file.id);
      await onChanged();
    });

  return (
    <section className="mt-3 rounded-md border border-rule p-3" aria-label={say("Files PM keeps")}>
      <h4 className="text-sm font-medium text-ink">{say("Files PM keeps")}</h4>
      <p className="text-xs text-ink3">
        {say(
          "Encrypted on this computer, and in every backup you make. A file you save from here isn’t encrypted.",
        )}
      </p>
      <ul className="mt-2 space-y-2">
        {files.map((file) => (
          <li key={file.id} className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words text-sm text-ink">{file.name}</p>
              <p className="text-xs text-ink3">
                {sayCommas([
                  sayList(file.kinds.map(sourceName)),
                  formatBytes(file.size),
                  say("kept {when}", {
                    when: formatWhen(new Date(file.kept_at * 1000).toISOString()),
                  }),
                ])}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy !== null}
                aria-label={say("Save {name} as a file", { name: file.name })}
                onClick={() => void saveAs(file)}
              >
                {say("Save it as a file…")}
              </Button>
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy !== null}
                aria-label={say("Read {name} again", { name: file.name })}
                onClick={() => void readAgain(file)}
              >
                {say("Read it again")}
              </Button>
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy !== null}
                aria-label={say("Delete {name}", { name: file.name })}
                onClick={() => setDeleting(file)}
              >
                {say("Delete")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={deleting !== null}
        title={say("Delete this file from PM?")}
        danger
        confirmLabel={say("Delete")}
        onConfirm={() => {
          const one = deleting;
          setDeleting(null);
          if (one !== null) void remove(one);
        }}
        onClose={() => setDeleting(null)}
      >
        {say(
          "What PM read from it stays. If you deleted the file you downloaded, this was the last one.",
        )}
      </ConfirmDialog>
    </section>
  );
}
