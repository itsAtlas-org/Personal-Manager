// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { ownRecordState, setOwnRecordActions } from "../lib/ipc";
import { recordActions } from "../lib/ownRecord";
import { Button, Callout } from "./ui";
import { say } from "../kit/lib/words";

/**
 * Whether PM may also record what the person does in it (`own_record.rs`, INVARIANTS.md I-50), asked once on
 * every tab. Nothing of that kind is recorded before a yes.
 *
 * Not in the first run: somebody who has only just met PM can't know what they would say yes to. There is no ✕,
 * because both ways out are an answer. It also tells the page what was answered in an earlier run, so it stays
 * mounted while it shows nothing; `hidden` is for when Settings, which has the same question, is open.
 */
export function RecordAsk({
  hidden,
  onAsking,
}: {
  hidden: boolean;
  /** Whether it is asking, once that is known. */
  onAsking?: (asking: boolean) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    // Read again when Settings closes: it may have been answered there.
    if (hidden) return;
    ownRecordState()
      .then((r) => {
        if (gone) return;
        recordActions(r.on && r.actions === true);
        const ask = r.on && r.actions === null && r.runs > 1;
        setAsking(ask);
        onAsking?.(ask);
      })
      .catch(() => {}); // The vault is closed or changing: the next time it is read.
    return () => {
      gone = true;
    };
  }, [hidden, onAsking]);

  async function answer(on: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      await setOwnRecordActions(on);
      recordActions(on);
      setAsking(false);
      onAsking?.(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (hidden || !asking) return null;
  return (
    <Callout
      tone="info"
      variant="strip"
      size="md"
      body="ink"
      live
      className="flex flex-wrap items-start justify-between gap-3"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p>{say("May PM record what you do in it?")}</p>
        <p className="text-xs">
          {say(
            "Which tabs you use, what you have PM do, and when, but not your words or names. It stays on this computer, for yourself or if you work on PM or a mod. A report you send to get PM fixed leaves it out. You can change this in Settings → Data & Security → What PM records.",
          )}
        </p>
        {failed && <p className="text-xs text-st-due">{say("Couldn't save that. Try again.")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void answer(false)}>
          {say("Don’t record it")}
        </Button>
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void answer(true)}>
          {say("Record it")}
        </Button>
      </div>
    </Callout>
  );
}
