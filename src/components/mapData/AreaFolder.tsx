// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Where areas are kept" in PM's "Map data" window (#1269): the one folder that an area goes to when it is
// downloaded. PM's own until the person chooses another, and that one from then on, on this computer. The
// folder is chosen in the system's own window, which PM's backend opens: this only shows which it is. What a
// folder of their own gives away is said beside the choice and never folded away.

import { useRef } from "react";

import type { MapDataInfo } from "../../lib/types";
import { Button, SectionLabel } from "../ui";
import { FocusHeir } from "./FocusHeir";
import { say } from "../../kit/lib/words";

const OFF = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

export function AreaFolder({
  info: { folder, folderIsOwn },
  busy,
  onOpen,
  onChoose,
  onOwn,
}: {
  info: Pick<MapDataInfo, "folder" | "folderIsOwn">;
  /** Something the window asked for is on its way. */
  busy: boolean;
  onOpen: () => void;
  onChoose: () => void;
  /** Back to PM's own. */
  onOwn: () => void;
}) {
  const change = useRef<HTMLButtonElement>(null);
  const unless = (what: () => void) => () => {
    if (!busy) what();
  };
  return (
    <section>
      <SectionLabel as="h3">{say("Where areas are kept")}</SectionLabel>
      {/* A status, so that choosing a folder and undoing that are both said. */}
      <div role="status" data-testid="map-folder" className="mt-2">
        <p className="text-sm text-ink2">
          {folderIsOwn
            ? say("In PM's own folder on this computer")
            : say("In the folder you chose")}
        </p>
        <p className="mt-0.5 break-words text-xs text-ink3">{folder}</p>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          aria-disabled={busy || undefined}
          className={OFF}
          onClick={unless(onOpen)}
        >
          {say("Open folder")}
        </Button>
        <Button
          ref={change}
          size="sm"
          aria-disabled={busy || undefined}
          className={OFF}
          onClick={unless(onChoose)}
        >
          {say("Choose another folder…")}
        </Button>
        {!folderIsOwn && (
          <FocusHeir heir={change}>
            <Button
              size="sm"
              variant="tertiary"
              aria-disabled={busy || undefined}
              className={OFF}
              onClick={unless(onOwn)}
            >
              {say("Use PM's own folder")}
            </Button>
          </FocusHeir>
        )}
      </div>
      <p className="mt-2 text-xs text-ink3">
        {folderIsOwn
          ? say(
              "Every area you download goes here. It isn't in your vault, so your backups don't grow with it: a map can be downloaded again.",
            )
          : say(
              "Every area you download from now on goes here, once all of it has come in. The ones you had stay where they are.",
            )}{" "}
        {say(
          "Anyone who can open a folder you choose can read the areas there, and see which places interested you.",
        )}
      </p>
    </section>
  );
}
