// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM says of a document that was closed while it was being saved (`useLeftSaving`,
// lib/docEditor/shown.ts): one quiet line until that is done, and nothing after it. If it couldn't be
// saved, the text is only in PM's memory, so the notice stays until the document is open again and has no
// × to lose it with.
//
// Inside the topmost dialog while one is open, for the reasons LinkNotice gives.

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import type { DocumentSession } from "../../lib/docEditor/session";
import { goBackTo, useLeftSaving } from "../../lib/docEditor/shown";
import { useTopmostModalDialog } from "../../lib/useDialogLayer";
import { Button, Callout, TONE_MIX, TONE_TOKEN } from "../ui";
import { Refusal } from "./Refusal";
import { say } from "../../kit/lib/words";

function Left({ session }: { session: DocumentSession }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const title = session.shownTitle;
  if (session.saving != null) {
    return (
      <p className="max-w-full truncate rounded-[var(--radius-sm)] border border-border bg-panel px-3 py-1.5 text-xs text-ink3 shadow-lg">
        {say("Saving “{title}”…", { title })}
      </p>
    );
  }
  return (
    <Callout
      tone="warning"
      size="md"
      body="ink"
      live={false}
      className="pointer-events-auto flex items-start justify-between gap-3 text-ink2 shadow-lg"
      style={{
        background: `color-mix(in oklab, var(${TONE_TOKEN.warning}) ${TONE_MIX.surface}%, var(--bg))`,
      }}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {say("PM couldn’t finish saving “{title}”.", { title })}{" "}
        <Refusal text={session.notice?.text ?? ""} />
      </span>
      <Button
        variant="secondary"
        size="xs"
        className="shrink-0"
        aria-label={say("Open “{title}”", { title })}
        onClick={() => goBackTo(session)}
      >
        {say("Open")}
      </Button>
    </Callout>
  );
}

export function LeftSaving() {
  const sessions = useLeftSaving();
  const dialog = useTopmostModalDialog();
  const notice = (
    <div
      role="status"
      className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex w-max max-w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 flex-col items-center gap-2"
    >
      {sessions.map((s) => (
        <Left key={s.key} session={s} />
      ))}
    </div>
  );
  return dialog ? createPortal(notice, dialog) : notice;
}
