// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Discard changes?", wherever PM is (#1135): the one dialog for everything that would lose what is
// typed in the document editor because it couldn't be written down (`beforeLosingText`,
// lib/docEditor/shown.ts), and the page's half of a quit the backend holds. Mounted once in main.tsx, outside App, so it is there on the lock and vault
// screens too, and still there if App has stopped working.
//
// It goes inside whichever dialog is on top when it is asked, for the reasons LinkNotice gives: that
// dialog keeps Tab, Escape and a screen reader to itself.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import {
  answerUnsavedAsk,
  editorHoldsText,
  editorShown,
  keepWhatIsTyped,
  quitHeld,
  type UnsavedAsk,
  unsavedText,
  useUnsavedAsk,
  watchUnsavedText,
} from "../../lib/docEditor/shown";
import { onQuitHeld, setUnsavedText } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import { useTopmostModalDialog } from "../../lib/useDialogLayer";
import { Button, ConfirmDialog } from "../ui";
import { say } from "../../kit/lib/words";

const WORDS: Record<UnsavedAsk["by"], { discard: string; back: string }> = {
  close: { discard: say("Discard"), back: say("Keep editing") },
  quit: { discard: say("Discard and quit PM"), back: say("Keep editing") },
  restart: { discard: say("Discard and go on"), back: say("Go back") },
};

function closingWords(): string {
  const shown = editorShown();
  if (shown.state === "open" && shown.session.saving != null) {
    return say(
      "PM goes on saving “{shownTitle}”, but what you’ve typed in it since you pressed Save will be lost.",
      { shownTitle: shown.session.shownTitle },
    );
  }
  return shown.state === "open" && shown.session.id != null
    ? say("What you’ve typed in “{title}” since you last saved it will be lost.", {
        title: shown.session.title,
      })
    : say("This document hasn’t been saved, so closing it loses what you’ve written.");
}

/** For the screens that take PM's place while the vault can't be read: what was being typed is still
 *  there behind them. Today only the curtain can come up over the editor. The unlock and open-error
 *  screens are only reached as PM starts, when nothing has been typed yet. */
export function UnsavedKept() {
  const unsaved = useSyncExternalStore(watchUnsavedText, editorHoldsText);
  if (!unsaved) return null;
  return (
    <p className="max-w-sm text-sm text-ink2">
      {say(
        "What you’ve typed in the document editor isn’t saved yet. PM is keeping it, and it’s back on screen when this vault is open again.",
      )}
    </p>
  );
}

export function UnsavedQuestion() {
  useEffect(() => subscribeUntilCleanup(() => onQuitHeld(quitHeld)), []);
  useEffect(keepWhatIsTyped, []);
  useEffect(() => {
    // One after the other: a "no longer" that overtook its "holds text" would leave a quit unasked.
    let sent = Promise.resolve();
    return watchUnsavedText((unsaved) => {
      sent = sent.then(() => setUnsavedText(unsaved)).catch(() => {});
    });
  }, []);

  const ask = useUnsavedAsk();
  const topmost = useTopmostModalDialog();
  // The dialog that was on top when the question came. Once it is up, the question itself is on top.
  const [place, setPlace] = useState<{ over: HTMLElement | null } | null>(null);
  if (ask && !place) setPlace({ over: topmost });
  if (!ask && place) setPlace(null);
  // That dialog can go while the question is up, and take it along (the vault is handed over, say). Then
  // it is asked again where nothing can.
  const over = place?.over;
  useEffect(() => {
    if (!over) return;
    const look = new MutationObserver(() => {
      if (!over.isConnected) setPlace({ over: null });
    });
    look.observe(document.body, { childList: true, subtree: true });
    return () => look.disconnect();
  }, [over]);

  // Or a dialog comes up over the question (the cover over a changing vault, which makes the page under it
  // inert): it goes on top of that one.
  const words = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (topmost && words.current && !topmost.contains(words.current)) setPlace({ over: topmost });
  }, [topmost]);

  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  if (!ask && copied) setCopied(null);

  if (!ask || !place) return null;
  const { discard, back } = WORDS[ask.by];
  const dialog = (
    <ConfirmDialog
      open
      title={say("Discard changes?")}
      confirmLabel={discard}
      cancelLabel={back}
      danger
      initialFocus="cancel"
      onConfirm={() => answerUnsavedAsk(true)}
      onClose={() => answerUnsavedAsk(false)}
    >
      <div ref={words}>
        {ask.by === "close" ? (
          closingWords()
        ) : (
          <>
            <p>
              {ask.by === "quit"
                ? say(
                    "What you’ve typed in the document editor hasn’t been saved, and quitting PM loses it. You can copy it first.",
                  )
                : say(
                    "What you’ve typed in the document editor hasn’t been saved, and this loses it. You can copy it first.",
                  )}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <Button
                variant="secondary"
                size="xs"
                onClick={() =>
                  void navigator.clipboard.writeText(unsavedText()).then(
                    () => setCopied("yes"),
                    () => setCopied("failed"),
                  )
                }
              >
                {say("Copy my text")}
              </Button>
              <span role="status" className="text-xs text-ink3">
                {copied === "yes"
                  ? say("Copied")
                  : copied === "failed"
                    ? say("PM couldn’t copy it")
                    : ""}
              </span>
            </div>
          </>
        )}
      </div>
    </ConfirmDialog>
  );
  return place.over ? createPortal(dialog, place.over) : dialog;
}
