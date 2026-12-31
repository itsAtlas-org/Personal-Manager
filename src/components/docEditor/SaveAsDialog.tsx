// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The title and project Save as gives the new document. (One that is new to begin with has its own in the
// editor's header.)

import { useEffect, useId, useRef, useState } from "react";

import {
  type DocumentSession,
  type EditorNotice,
  ENGINE_READY,
  isUnsorted,
  nameTooLong,
  noEngine,
  PROJECT_TOO_LONG,
  TITLE_TOO_LONG,
} from "../../lib/docEditor/session";
import { readReviewAiEnabled } from "../../lib/reviewPrefs";
import { Button, Callout, Dialog, Input, useFieldA11y } from "../ui";
import { EngineNote } from "./EngineNote";
import { IntoView } from "./IntoView";
import { useProjectPlace } from "./useProjectPlace";
import { say } from "../../kit/lib/words";

/** "Notes (copy)", or the title alone where that would be too long. */
const copyTitle = (title: string) =>
  nameTooLong(say("{title} (copy)", { title })) ? title : say("{title} (copy)", { title });

interface Props {
  session: DocumentSession;
  onClose: () => void;
}

export function SaveAsDialog({ session, onClose }: Props) {
  const [title, setTitle] = useState(copyTitle(session.title));
  const [project, setProject] = useState(session.project);
  const [failed, setFailed] = useState<EditorNotice | null>(null);
  /** The engine came to be ready while this was open, and nothing has been pressed since. */
  const [nowReady, setNowReady] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const titleOver = nameTooLong(title);
  const projectOver = nameTooLong(project);
  const tooLong = titleOver || projectOver;
  const name = project.trim();
  const unsorted = isUnsorted(name);
  const { projects, note } = useProjectPlace(project);
  const place = !unsorted
    ? (note ?? say("Empty it to leave the document Unsorted."))
    : readReviewAiEnabled()
      ? say(
          "Empty means Unsorted: it waits under To review in Documents, where PM suggests a project.",
        )
      : say("Empty means Unsorted: it waits under To review in Documents for you to file it.");

  const titleField = useFieldA11y({
    error: titleOver ? TITLE_TOO_LONG : undefined,
  });
  const projectField = useFieldA11y(
    projectOver ? { error: PROJECT_TOO_LONG } : { description: place },
  );
  const busy = session.saving != null;

  async function submit() {
    if (busy || tooLong) return;
    setFailed(null);
    setNowReady(false);
    const refused = await session.create(title.trim(), unsorted ? "" : name);
    if (!refused) onClose();
    // The engine's own note says that one, above the buttons. Every other is said here.
    else if (!noEngine(refused)) setFailed(refused);
  }

  // The engine has been set up while the form was open. Its note goes, and with it the button that was
  // pressed, so focus would be left on nothing.
  const engine = session.engine.state;
  const engineWas = useRef(engine);
  useEffect(() => {
    const came = engine === "ready" && engineWas.current !== "ready";
    engineWas.current = engine;
    setNowReady(came);
    const button = saveButton.current;
    if (!came || !button) return;
    const dialog = button.closest<HTMLElement>("[role=dialog]")!;
    const at = document.activeElement;
    if (at !== document.body && at !== dialog) return;
    (button.disabled ? dialog.querySelector<HTMLElement>("[data-autofocus]") : button)?.focus();
  }, [engine]);

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={say("Save as a new document")}
      helpId="document-editor-save"
      widthClassName="max-w-md"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={busy}>
            {say("Cancel")}
          </Button>
          {/* `aria-disabled` while it works, so the press doesn't lose its focus. */}
          <Button
            ref={saveButton}
            variant="primary"
            onClick={() => void submit()}
            aria-disabled={busy || undefined}
            disabled={tooLong}
          >
            {busy ? say("Saving…") : say("Save")}
          </Button>
        </>
      }
    >
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-1">
          <label {...titleField.labelProps} className="text-sm text-ink2">
            {say("Title")}
          </label>
          <Input
            {...titleField.controlProps}
            data-autofocus
            value={title}
            readOnly={busy}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTitle(e.target.value)}
          />
          {titleOver && (
            <p {...titleField.errorProps} className="text-xs text-st-due">
              {TITLE_TOO_LONG}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <label {...projectField.labelProps} className="text-sm text-ink2">
            {say("Project")}
          </label>
          <Input
            {...projectField.controlProps}
            list={listId}
            value={project}
            readOnly={busy}
            placeholder={say("Unsorted")}
            onChange={(e) => setProject(e.target.value)}
          />
          <datalist id={listId}>
            {projects?.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          {projectOver ? (
            <p {...projectField.errorProps} className="text-xs text-st-due">
              {PROJECT_TOO_LONG}
            </p>
          ) : (
            <p {...projectField.descriptionProps} className="text-xs text-ink3">
              {place}
            </p>
          )}
        </div>
        {/* Enter in either box saves. */}
        <button type="submit" hidden />
      </form>
      <EngineNote session={session} className="mt-3" />
      <div role="status">
        {nowReady && <p className="mt-3 text-sm text-ink3">{ENGINE_READY}</p>}
      </div>
      {failed && (
        <IntoView when={failed}>
          <Callout className="mt-3" body="ink">
            {failed.text}
          </Callout>
        </IntoView>
      )}
    </Dialog>
  );
}
