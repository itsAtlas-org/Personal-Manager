// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's dialog, mounted once in App (#1135). It draws whatever `editDocument` or
// `newDocument` (lib/docEditor/shown.ts) opened, and loads the editor itself only then. One Modal for
// all three states, so focus goes back to what opened it whichever way it ends.

import { lazy, Suspense, useId, useRef } from "react";

import { closeEditor, useEditorShown } from "../../lib/docEditor/shown";
import { useReader } from "../../lib/reader";
import { Button, Callout, Modal } from "../ui";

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

  const waiting = (title: string) => (
    <div className="p-5">
      <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink">
        {title}
      </h1>
      <p role="status" className="mt-2 text-sm text-ink4">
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
      heightClassName={shown.state === "failed" ? undefined : "h-full"}
      overflowClassName="overflow-hidden"
      className="flex flex-col"
    >
      {shown.state === "opening" ? (
        waiting(shown.title)
      ) : shown.state === "failed" ? (
        <div className="p-5">
          <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink">
            {shown.title}
          </h1>
          <Callout className="mt-3" body="ink">
            {shown.message}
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
