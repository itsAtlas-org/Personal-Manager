// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's dialog, mounted once in App (#1135). It draws whatever `editDocument` or
// `newDocument` (lib/docEditor/shown.ts) opened, and loads the editor itself only then. One Modal for
// all three states, so focus goes back to what opened it whichever way it ends.

import { lazy, Suspense, useId, useRef } from "react";

import {
  allowEditing,
  closeEditor,
  editingSignIn,
  providerOf,
  useEditorShown,
} from "../../lib/docEditor/shown";
import { useReader } from "../../lib/reader";
import { SignInWait } from "../SignInWait";
import { Button, Callout, IconButton, Modal } from "../ui";
import { Refusal } from "./Refusal";

const DocumentEditor = lazy(() =>
  import("./DocumentEditor").then((m) => ({ default: m.DocumentEditor })),
);

export function DocumentEditorHost() {
  const shown = useEditorShown();
  const { openReaderById } = useReader();
  const titleId = useId();
  // What Escape and a press outside do while the editor is up: it may have something to ask.
  const close = useRef<(() => void) | null>(null);
  if (shown.state === "closed") return null;
  const small =
    shown.state === "failed" ||
    shown.state === "asking" ||
    (shown.state === "opening" && shown.waitingFor != null);

  const waiting = (title: string) => (
    <div className="p-5">
      <div className="flex items-start gap-3">
        <h1
          id={titleId}
          className="min-w-0 flex-1 truncate font-head text-lg font-semibold text-ink"
        >
          {title}
        </h1>
        <IconButton label="Close" onClick={closeEditor}>
          ✕
        </IconButton>
      </div>
      <p role="status" className="mt-2 text-sm text-ink3">
        Opening…
      </p>
    </div>
  );

  return (
    <Modal
      open
      onClose={() => (close.current ?? closeEditor)()}
      labelledBy={titleId}
      widthClassName="max-w-5xl"
      heightClassName={small ? undefined : "h-full"}
      overflowClassName="overflow-hidden"
      className="flex flex-col"
    >
      {shown.state === "opening" && shown.waitingFor ? (
        <div className="p-5">
          <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink">
            {shown.title}
          </h1>
          <SignInWait
            className="mt-2"
            label={editingSignIn(shown.waitingFor)}
            provider={providerOf(shown.waitingFor)}
            onCancel={closeEditor}
          />
        </div>
      ) : shown.state === "opening" ? (
        waiting(shown.title)
      ) : shown.state === "asking" ? (
        <div className="p-5">
          <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink">
            {shown.title}
          </h1>
          <p className="mt-2 max-w-prose text-sm text-ink2">
            PM can only read your files in{" "}
            {shown.home === "one_drive" ? "OneDrive" : "Google Drive"} so far. To edit them here,{" "}
            {providerOf(shown.home)} has to let PM change them too. It asks once for this account,
            and its page speaks of all your files. PM changes a file only when you press Save on it.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="tertiary" onClick={closeEditor}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void allowEditing()}>
              Ask {providerOf(shown.home)}
            </Button>
          </div>
        </div>
      ) : shown.state === "failed" ? (
        <div className="p-5">
          <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink">
            {shown.title}
          </h1>
          <Callout className="mt-3" body="ink">
            <Refusal text={shown.message} />
          </Callout>
          <div className="mt-5 flex justify-end">
            <Button variant="tertiary" onClick={closeEditor}>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <Suspense fallback={waiting(shown.session.title || "New document")}>
          <DocumentEditor
            key={shown.session.key}
            session={shown.session}
            titleId={titleId}
            closeRef={close}
            onRead={openReaderById}
          />
        </Suspense>
      )}
    </Modal>
  );
}
