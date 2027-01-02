// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor as a window over PM, mounted once in App (#1135), or as a page in the Documents tab
// (#1137), whichever the person chose. Both draw whatever `editDocument` or `newDocument`
// (lib/docEditor/shown.ts) opened, and load the editor itself only then. As a window it is one Modal for all
// its states, so focus goes back to what opened it whichever way it ends.

import { lazy, type ReactNode, type RefObject, Suspense, useEffect, useId, useRef } from "react";

import {
  allowEditing,
  closeEditor,
  editingSignIn,
  type EditorShown,
  openOnItsOwn,
  useEditorCalls,
  useEditorPlace,
  useEditorShown,
} from "../../lib/docEditor/shown";
import { providerOf } from "../../lib/docEditor/keptEdit";
import { TurnQuestion } from "./TurnQuestion";
import { useReader } from "../../lib/reader";
import { SignInWait } from "../SignInWait";
import { Button, Callout, IconButton, Modal } from "../ui";
import { Refusal } from "./Refusal";
import { say } from "../../kit/lib/words";

const DocumentEditor = lazy(() =>
  import("./DocumentEditor").then((m) => ({ default: m.DocumentEditor })),
);

/** What there is to say or to edit, whichever of the two it is in. */
function Inside({
  shown,
  titleId,
  closeRef,
}: {
  shown: Exclude<EditorShown, { state: "closed" }>;
  titleId: string;
  closeRef: RefObject<(() => void) | null>;
}): ReactNode {
  const { openReaderById } = useReader();
  const waiting = (title: string, doing = say("Opening…")) => (
    <div className="p-5">
      <div className="flex items-start gap-3">
        <h1
          id={titleId}
          className="min-w-0 flex-1 truncate font-head text-lg font-semibold text-ink"
        >
          {title}
        </h1>
        <IconButton label={say("Close")} onClick={closeEditor}>
          ✕
        </IconButton>
      </div>
      <p role="status" className="mt-2 text-sm text-ink3">
        {doing}
      </p>
    </div>
  );

  return (
    <>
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
        waiting(shown.title, shown.doing)
      ) : shown.state === "turning" ? (
        <TurnQuestion shown={shown} titleId={titleId} />
      ) : shown.state === "asking" ? (
        <div className="p-5">
          <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink">
            {shown.title}
          </h1>
          <p className="mt-2 max-w-prose text-sm text-ink2">
            {shown.home === "one_drive"
              ? say(
                  "PM can only read your files in OneDrive so far. To edit them here, {home} has to let PM change them too. It asks once for this account, and its page speaks of all your files. PM changes a file only when you press Save on it.",
                  { home: providerOf(shown.home) },
                )
              : say(
                  "PM can only read your files in Google Drive so far. To edit them here, {home} has to let PM change them too. It asks once for this account, and its page speaks of all your files. PM changes a file only when you press Save on it.",
                  { home: providerOf(shown.home) },
                )}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="tertiary" onClick={closeEditor}>
              {say("Cancel")}
            </Button>
            <Button variant="primary" onClick={() => void allowEditing()}>
              {say("Ask {home}", { home: providerOf(shown.home) })}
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
          {shown.draft && (
            <p className="mt-3 max-w-prose text-sm text-ink2">
              {say("What you typed in it and didn’t save is still here.")}
            </p>
          )}
          <div className="mt-5 flex justify-end gap-2">
            {shown.draft && (
              <Button
                variant="secondary"
                onClick={() => void openOnItsOwn(shown.draft!, shown.title)}
              >
                {say("Open it as a new document")}
              </Button>
            )}
            <Button variant="tertiary" onClick={closeEditor}>
              {say("Close")}
            </Button>
          </div>
        </div>
      ) : (
        <Suspense fallback={waiting(shown.session.title || say("New document"))}>
          <DocumentEditor
            key={shown.session.key}
            session={shown.session}
            titleId={titleId}
            closeRef={closeRef}
            onRead={openReaderById}
          />
        </Suspense>
      )}
    </>
  );
}

interface Tabs<V extends string> {
  /** The tab that is open, and the way to another. */
  view: V | "documents";
  onView: (view: V | "documents") => void;
}

/** The window, over whatever is open. */
export function DocumentEditorHost<V extends string>({ view, onView }: Tabs<V>) {
  const shown = useEditorShown();
  const place = useEditorPlace();
  const titleId = useId();
  // What Escape and a press outside do while the editor is up: it may have something to do first.
  const close = useRef<(() => void) | null>(null);
  useTheTab(view, onView);
  if (shown.state === "closed" || place === "page") return null;
  const small =
    shown.state === "failed" ||
    shown.state === "asking" ||
    shown.state === "turning" ||
    (shown.state === "opening" && (shown.waitingFor ?? shown.doing) != null);
  return (
    <Modal
      open
      onClose={() => (close.current ?? closeEditor)()}
      labelledBy={titleId}
      widthClassName={small ? "max-w-[44rem]" : "max-w-[66rem]"}
      heightClassName={small ? undefined : "h-full"}
      overflowClassName="overflow-hidden"
      className="flex flex-col"
    >
      <Inside shown={shown} titleId={titleId} closeRef={close} />
    </Modal>
  );
}

/** As a page it is in the Documents tab: opened from elsewhere, PM goes there, and back once the document is
 *  closed. */
function useTheTab<V extends string>(view: Tabs<V>["view"], onView: Tabs<V>["onView"]): void {
  const page = useEditorPlace() === "page";
  const open = useEditorShown().state !== "closed";
  const calls = useEditorCalls();
  const { closeReader } = useReader();
  const from = useRef<Tabs<V>["view"] | null>(null);
  const answered = useRef(calls);
  useEffect(() => {
    if (answered.current === calls) return;
    answered.current = calls;
    if (!page || !open) return;
    closeReader();
    if (view === "documents") return;
    from.current = view;
    onView("documents");
  }, [calls, page, open, view, onView, closeReader]);
  // Been to another tab with the document open, they are at home in Documents.
  const was = useRef(view);
  useEffect(() => {
    if (was.current === "documents" && view !== "documents") from.current = null;
    was.current = view;
  }, [view]);
  useEffect(() => {
    if (open) return;
    const back = from.current;
    from.current = null;
    // Gone on to another tab meanwhile, they stay there.
    if (page && back && view === "documents") onView(back);
  }, [open, page, view, onView]);
}

/** The page, over the list of documents, which stays as it was under it. */
export function DocumentEditorPage({ children }: { children: ReactNode }) {
  const shown = useEditorShown();
  const page = useEditorPlace() === "page";
  const titleId = useId();
  const close = useRef<(() => void) | null>(null);
  const editing = page && shown.state !== "closed";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col" inert={editing}>
        {children}
      </div>
      {editing && (
        <section
          aria-labelledby={titleId}
          data-editor-page
          tabIndex={-1}
          className="absolute inset-0 z-10 flex flex-col overflow-hidden bg-bg outline-none"
        >
          <Inside shown={shown} titleId={titleId} closeRef={close} />
        </section>
      )}
    </div>
  );
}
