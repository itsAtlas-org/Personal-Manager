// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The question before PM watches a document or folder (#1513), and before it stops. PM keeps no text of a
// connected document otherwise, so this is where the user says yes to keeping its entries: what is kept,
// where, and how it ends are said here, before the yes.

import { useState } from "react";
import { stopWatching, watchDocument, watchFolder } from "../lib/ipc";
import type { WatchAsk } from "../lib/watching";
import { Callout, ConfirmDialog } from "./ui";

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      if ("stop" in ask) await stopWatching(ask.stop.id);
      else if (ask.begin === "document") await watchDocument(ask.document);
      else await watchFolder(ask.folder);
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
          ? "Stop watching?"
          : folder
            ? "Watch this folder?"
            : "Watch this document for additions?"
      }
      confirmLabel={stopping ? "Stop and delete entries" : "Watch"}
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
          PM deletes the entries it kept and which of them were new. The{" "}
          {folder ? "folder" : "document"} stays where it is.
        </p>
      ) : (
        <>
          <p className="mt-2">
            {folder
              ? "PM reads the documents in this folder, not in the folders inside it, and tells you about new documents and new entries."
              : "While the assistant is on, PM asks about once an hour whether it changed. When it did, PM reads it and tells you what was added."}
          </p>
          <p className="mt-2">
            To compare, PM keeps the entries on this computer, encrypted. Stop at any time and they
            are deleted. A few entries go to the assistant&apos;s model with the daily plan, to pick
            the line on top of Focus, and with a question in Focus that they fit.
          </p>
          {!on && (
            <Callout tone="info" className="mt-3">
              The assistant is off on this computer. PM starts reading once you turn it on.
            </Callout>
          )}
        </>
      )}
      {error && <Callout className="mt-3">{error}</Callout>}
    </ConfirmDialog>
  );
}
