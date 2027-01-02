// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";

import { say } from "../../kit/lib/words";
import { formatBytes } from "../../lib/format";
import type { PullInto, PullProgress } from "../../lib/types";
import { useDepth } from "../../theme";
import { Button } from "../ui";

/** What a server says that PM has words for. Ollama's own ("pulling manifest") stay as they are. */
const STATUS: Record<string, string> = {
  downloading: say("downloading"),
  paused: say("paused in LM Studio"),
};

/** What a download is doing, under its bar, and its Cancel: on the start card, on a model's card, or above the
 *  folded list. LM Studio can't be told to stop, so there PM only stops waiting. */
export function PullStatus({
  progress,
  into,
  onCancel,
  action,
}: {
  progress: PullProgress | null;
  into: PullInto | null;
  onCancel: () => void;
  /** Beside Cancel: a way to the card, when it is folded away. */
  action?: ReactNode;
}) {
  const { showMeta } = useDepth();
  const studio = into === "lm_studio";
  return (
    <>
      <div className="mt-1 flex items-center justify-between gap-2">
        <p className="min-w-0 truncate font-mono text-[0.625rem] text-ink4">
          {progress ? (STATUS[progress.status] ?? progress.status) : say("starting…")}
          {showMeta && progress?.total_bytes
            ? ` · ${formatBytes(progress.completed_bytes)} / ${formatBytes(progress.total_bytes)}`
            : ""}
        </p>
        <span className="flex shrink-0 items-center gap-1.5">
          {action}
          <Button variant="tertiary" size="sm" onClick={onCancel}>
            {studio ? say("Stop waiting") : say("Cancel")}
          </Button>
        </span>
      </div>
      {studio && (
        <p className="mt-1 text-[0.6875rem] text-ink4">
          {say("LM Studio downloads it. To stop the download itself, stop it in LM Studio.")}
        </p>
      )}
    </>
  );
}
