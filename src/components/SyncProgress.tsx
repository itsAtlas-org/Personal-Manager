// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Button, Callout, ConfirmDialog } from "./ui";
import { IngestProgress } from "./IngestProgress";
import { say, sayWith } from "../kit/lib/words";

/**
 * The **in-flight sync UI** shared by every index-only connector: the progress bar, the "keeps running
 * in the background" reassurance, and the confirm-gated Stop control (stopping keeps everything indexed
 * so far). `label` is the bar caption ("Indexing your Drive", "Indexing folder", …); `sizeQuestion` is
 * the stop-box opener (the cloud connectors warn about *size*, local folders just ask). The Stop confirm
 * dialog lives here so all three connectors share one copy.
 */
export function SyncProgress({
  processed,
  total,
  label,
  startedAt,
  sizeQuestion = say("Changed your mind about the size of this?"),
  stopping,
  confirmStop,
  setConfirmStop,
  onStop,
}: {
  processed: number;
  total: number | null;
  label: string;
  /** Epoch ms the backend started this sync, so the Everything-level elapsed timer survives a remount. */
  startedAt?: number | null;
  sizeQuestion?: string;
  stopping: boolean;
  confirmStop: boolean;
  setConfirmStop: (v: boolean) => void;
  onStop: () => void;
}) {
  return (
    <>
      <div className="mt-3">
        <IngestProgress
          processed={processed}
          total={total}
          label={label}
          startedAt={startedAt ?? undefined}
        />
        <p className="mt-1 text-xs text-ink3">
          {say("Indexing keeps going in the background, so you can leave this page.")}
        </p>
        {/* Standing prose about what Stop does, not a failure — so it stays silent. */}
        <Callout body="ink" live={false} className="mt-2 text-ink3">
          {sizeQuestion}{" "}
          {sayWith(
            "<b>Stopping keeps everything indexed so far</b> — those files stay searchable; the rest just won’t be indexed until you sync again.",
            { b: (c) => <span className="text-ink2">{c}</span> },
          )}
          <div className="mt-2">
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => setConfirmStop(true)}
              disabled={stopping}
              className="hover:text-st-due"
            >
              {stopping ? say("Stopping…") : say("Stop indexing")}
            </Button>
          </div>
        </Callout>
      </div>

      <ConfirmDialog
        open={confirmStop}
        title={say("Stop indexing?")}
        danger
        confirmLabel={say("Stop indexing")}
        onConfirm={() => {
          setConfirmStop(false);
          onStop();
        }}
        onClose={() => setConfirmStop(false)}
      >
        {say(
          "Everything indexed so far is kept and stays searchable — only the files not yet reached will be left out, and a later sync picks them up where this one stopped. You can resume any time with “Sync now”.",
        )}
      </ConfirmDialog>
    </>
  );
}
