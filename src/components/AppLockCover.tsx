// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is seen when PM has locked itself (lib/appLock): the lock screen, over everything but the title bar,
// so the window can still be moved and closed.
//
// The page stays as it is under it, and that is the point: a mail half written, an unsaved document, a
// dialog with answers in it are nowhere else. It is hidden, not only covered (`data-app-locked` in
// index.css), so nothing of it can be seen, pressed, reached by Tab or read out, whatever draws itself on
// top of the page later. A hidden frame goes on running, so a mod can still save.

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { setAppLocked, useAppCovered } from "../lib/appLock";
import { useDialogLayer } from "../lib/useDialogLayer";
import { say } from "../kit/lib/words";
import { LockScreen } from "./LockScreen";

export function AppLockCover() {
  return useAppCovered() ? <Cover /> : null;
}

function Cover() {
  const box = useRef<HTMLDivElement>(null);
  // The topmost dialog, so that the question about unsaved text comes up on it when PM is closed.
  useDialogLayer(true, box);
  // Read while this is drawn for the first time: the lock screen's own effect takes focus after it.
  const [before] = useState(() => document.activeElement);
  useLayoutEffect(
    () => () => {
      // After the page is shown again: nothing hidden takes focus.
      requestAnimationFrame(() => {
        if (before instanceof HTMLElement && before.isConnected)
          before.focus({ preventScroll: true });
      });
    },
    [before],
  );
  return createPortal(
    <div
      ref={box}
      data-app-lock
      role="alertdialog"
      aria-modal="true"
      aria-label={say("PM is locked")}
      // Over popovers, menus and the cover of a changing vault.
      className="pm-shell fixed inset-x-0 bottom-0 top-9 z-[90]"
    >
      <LockScreen again onUnlocked={() => setAppLocked(false)} />
    </div>,
    document.body,
  );
}
