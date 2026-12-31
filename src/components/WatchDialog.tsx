// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The question before PM watches a document or folder (#1513), and before it stops. PM keeps no text of a
// connected document otherwise, so this is where the user says yes to keeping its entries: what is kept,
// where, and how it ends are said here, before the yes.

import { useState } from "react";
import { SORTINGS } from "../lib/entryFiling";
import { stopWatching, watchDocument, watchFolder } from "../lib/ipc";
import type { WatchSorting } from "../lib/types";
import type { WatchAsk } from "../lib/watching";
import { Callout, ConfirmDialog, RadioChoice } from "./ui";
import { say } from "../kit/lib/words";

export function WatchDialog({
  ask,
  on,
  onClose,
}: {
  ask: WatchAsk;
  /** The assistant is on, which is what reads. */
  on: boolean;
  onClose: () => void;
}) {
  const [sorting, setSorting] = useState<WatchSorting>("ask");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      if ("stop" in ask) await stopWatching(ask.stop.id);
      else if (ask.begin === "document") await watchDocument(ask.document, sorting);
      else await watchFolder(ask.folder, sorting);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  const stopping = "stop" in ask;
  const folder = stopping ? ask.stop.kind === "folder" : ask.begin === "folder";
  return (
    <ConfirmDialog
      open
      title={
        stopping
          ? say("Stop watching?")
          : folder
            ? say("Watch this folder?")
            : say("Watch this document for additions?")
      }
      confirmLabel={stopping ? say("Stop and delete entries") : say("Watch")}
      danger={stopping}
      busy={busy}
      initialFocus={stopping ? "cancel" : undefined}
      onConfirm={() => void confirm()}
      onClose={onClose}
    >
      <p className="font-medium text-ink [overflow-wrap:anywhere]">
        {stopping ? ask.stop.name : ask.name}
      </p>
      {stopping ? (
        <p className="mt-2">
          {folder
            ? say(
                "PM deletes the entries it kept, which of them were new, and where they were filed. The folder stays where it is.",
              )
            : say(
                "PM deletes the entries it kept, which of them were new, and where they were filed. The document stays where it is.",
              )}
        </p>
      ) : (
        <>
          <p className="mt-2">
            {folder
              ? say(
                  "PM reads the documents in this folder, not in the folders inside it, and tells you about new documents and new entries.",
                )
              : say(
                  "While the assistant is on, PM reads it again after a sync finds it changed, and tells you what was added.",
                )}
          </p>
          <p className="mt-2">
            {say(
              "To compare, PM keeps the entries on this computer, encrypted. Stop at any time and they are deleted. A few entries go to the assistant's model with the daily plan, to pick the line on top of Focus, and with a question in Focus that they fit.",
            )}
          </p>
          <fieldset className="mt-3">
            <legend className="font-medium text-ink">{say("New entries and your projects")}</legend>
            <div className="mt-1">
              {SORTINGS.map(({ value, label, detail }) => (
                <RadioChoice
                  key={value}
                  name="watch-sorting"
                  value={value}
                  current={sorting}
                  onSelect={setSorting}
                  label={label}
                  detail={detail}
                  disabled={busy}
                />
              ))}
            </div>
            {sorting !== "off" && (
              <p className="mt-1 text-xs text-ink3">
                {say(
                  "Your background AI model reads each new entry with the names of your projects. A cloud model may charge for it. With nothing new, no model is asked.",
                )}
              </p>
            )}
          </fieldset>
          {!on && (
            <Callout tone="info" className="mt-3">
              {say("The assistant is off on this computer. PM starts reading once you turn it on.")}
            </Callout>
          )}
        </>
      )}
      {error && <Callout className="mt-3">{error}</Callout>}
    </ConfirmDialog>
  );
}
