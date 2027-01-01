// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM shows about a change of the vault's key or place (lib/vaultChange): a cover while it runs, and a
// strip for as long as one that stopped half-way is waiting for PM to restart.

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { relaunch } from "@tauri-apps/plugin-process";
import { beforeLosingText } from "../lib/docEditor/shown";
import { quitDuringChange } from "../lib/ipc";
import { isChanging, useVaultChange } from "../lib/vaultChange";
import { Button, Callout, Modal } from "./ui";
import { Progress } from "./ui/Progress";
import { say } from "../kit/lib/words";

/** Over everything but the title bar, so PM can still be moved and closed. It has nothing to press and
 *  goes by itself, whichever way the change ends; what started the change then says how it went.
 *
 *  Closed in the middle of it, PM finishes first. It says so here, and whoever can't wait can still close it:
 *  the next start then puts the vault back as it was, or finishes a move that had got to the new place.
 *  `canQuit` is for the main window, the only one that
 *  may close PM. */
export function VaultChangeCover({ canQuit = true }: { canQuit?: boolean }) {
  const change = useVaultChange();
  return isChanging(change) ? <Cover closing={change === "closing"} canQuit={canQuit} /> : null;
}

/** Drawn at the end of the body, so it is the last dialog in the page, and so the topmost, over one that
 *  is drawn there itself (the task editor). What else hangs from the body is under the cover too: a
 *  popover left open in the pop-out Calendar, that editor. It is made `inert` here, as the page is by
 *  `UnderVaultChangeCover`. The question about unsaved text goes inside the dialog on top, so it is asked
 *  on the cover, not under it. */
function Cover({ closing, canQuit }: { closing: boolean; canQuit: boolean }) {
  const title = useId();
  const about = useId();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const under = [...document.body.children].filter(
      (el): el is HTMLElement =>
        el instanceof HTMLElement &&
        !el.inert &&
        el !== box.current &&
        !el.querySelector(`[${UNDER}]`),
    );
    under.forEach((el) => (el.inert = true));
    return () => under.forEach((el) => (el.inert = false));
  }, []);
  return createPortal(
    // Over a popover's panel (`z-[60]`) and the right-click menu (`z-[70]`), which would otherwise lie
    // undimmed on the cover and look as if they still worked.
    <div ref={box} className="relative z-[80]">
      <Modal
        open
        onClose={() => {}}
        role="alertdialog"
        labelledBy={title}
        describedBy={about}
        widthClassName="max-w-sm"
        className="p-5"
      >
        <div role="status">
          <h2 id={title} className="font-ui text-base font-semibold text-ink">
            {closing ? say("PM closes when this is done") : say("Changing your vault…")}
          </h2>
          <p id={about} className="mt-1 text-sm text-ink3">
            {closing
              ? canQuit
                ? say(
                    "It is finishing the change to your vault first, which can take a few minutes. If you close it now, PM undoes the change the next time you open it, or finishes it if it was nearly done.",
                  )
                : say(
                    "It is finishing the change to your vault first, which can take a few minutes. You can close PM at once from its main window.",
                  )
              : say(
                  "PM is going through every file in it, which can take a few minutes. Keep PM open. It carries on by itself when this is done.",
                )}
          </p>
        </div>
        <Progress label={say("Changing your vault")} className="mt-4" />
        {closing && canQuit && (
          <div className="mt-4 flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                beforeLosingText("quit", () => void quitDuringChange().catch(() => {}))
              }
            >
              {say("Close PM now")}
            </Button>
          </div>
        )}
      </Modal>
    </div>,
    document.body,
  );
}

/** Marks the page, whose window keeps its title bar. */
const UNDER = "data-under-vault-cover";

/** The page the cover lies over. It is `inert` meanwhile: a control pressed there would seem to do
 *  nothing, then do it once the change is over. The title bar stays outside, and works. */
export function UnderVaultChangeCover({
  className,
  children,
  ...marks
}: {
  className?: string;
  children: ReactNode;
  /** The page is under the app lock's cover too (AppLockCover). */
  "data-under-app-lock"?: string;
}) {
  return (
    <div {...marks} {...{ [UNDER]: "" }} className={className} inert={isChanging(useVaultChange())}>
      {children}
    </div>
  );
}

/** No Dismiss: it is true until PM restarts. `canRestart` is for the main window, the only one that may
 *  restart PM. */
export function VaultChangeFailedStrip({ canRestart = true }: { canRestart?: boolean }) {
  const failed = useVaultChange() === "failed";
  const [error, setError] = useState<string | null>(null);
  if (!failed) return null;
  return (
    <Callout variant="strip" size="md" className="flex items-center justify-between gap-3">
      <span>
        {canRestart
          ? error
            ? say(
                "A change to your vault didn't finish. Restart PM now. Anything you do before then will be undone. PM couldn't restart itself ({error}): close it and open it again.",
                { error },
              )
            : say(
                "A change to your vault didn't finish. Restart PM now. Anything you do before then will be undone.",
              )
          : error
            ? say(
                "A change to your vault didn't finish. Restart PM now, from its main window. Anything you do before then will be undone. PM couldn't restart itself ({error}): close it and open it again.",
                { error },
              )
            : say(
                "A change to your vault didn't finish. Restart PM now, from its main window. Anything you do before then will be undone.",
              )}
      </span>
      {canRestart && (
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          onClick={() =>
            beforeLosingText("restart", () => void relaunch().catch((e) => setError(String(e))))
          }
        >
          {say("Restart PM")}
        </Button>
      )}
    </Callout>
  );
}
