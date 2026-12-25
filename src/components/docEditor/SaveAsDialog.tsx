// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The title and project a new document is saved with: Save as, and the first Save of a new one.

import { useEffect, useId, useRef, useState } from "react";

import {
  type DocumentSession,
  type EditorNotice,
  ENGINE_READY,
  noEngine,
} from "../../lib/docEditor/session";
import { listEntities, listProjects } from "../../lib/ipc";
import { readReviewAiEnabled } from "../../lib/reviewPrefs";
import { Button, Callout, Dialog, Input, useFieldA11y } from "../ui";
import { EngineNote } from "./EngineNote";
import { IntoView } from "./IntoView";

/** `ingest::edit::MAX_TITLE_CHARS` and `MAX_PROJECT_CHARS`, and what is said past each. */
const MAX_NAME = 200;
const TITLE_TOO_LONG = `That title is too long (the most is ${MAX_NAME} characters).`;
const PROJECT_TOO_LONG = `That project name is too long (the most is ${MAX_NAME} characters).`;

const over = (name: string) => [...name.trim()].length > MAX_NAME;

/** "Notes (copy)", or the title alone where that would be too long. */
const copyTitle = (title: string) => (over(`${title} (copy)`) ? title : `${title} (copy)`);

interface Props {
  session: DocumentSession;
  onClose: () => void;
}

export function SaveAsDialog({ session, onClose }: Props) {
  const isNew = session.id == null;
  const [title, setTitle] = useState(isNew ? "" : copyTitle(session.title));
  const [project, setProject] = useState(session.project);
  const [projects, setProjects] = useState<string[] | null>(null);
  /** Other names a project goes by, taught or learned, each with the project's own. */
  const [aliases, setAliases] = useState<ReadonlyMap<string, string> | null>(null);
  const [failed, setFailed] = useState<EditorNotice | null>(null);
  /** The engine came to be ready while this was open, and nothing has been pressed since. */
  const [nowReady, setNowReady] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    let gone = false;
    // Each on its own, and without either a project can still be typed.
    listProjects()
      .then((all) => !gone && setProjects(all.filter((p) => p !== "Unsorted")))
      .catch(() => {});
    listEntities("project")
      .then((all) => {
        const named = all.flatMap((e) => e.aliases.map((a) => [a, e.canonical_name] as const));
        if (!gone) setAliases(new Map(named));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);

  const titleOver = over(title);
  const projectOver = over(project);
  const tooLong = titleOver || projectOver;
  const name = project.trim();
  const unsorted = name === "" || name.toLowerCase() === "unsorted";
  // In the backend's order (`tasks::lookup_project`): the name itself, a name it also goes by, then the
  // name in other capitals.
  const known = projects?.includes(name)
    ? name
    : (aliases?.get(name) ?? projects?.find((p) => p.toLowerCase() === name.toLowerCase()));
  const place = unsorted
    ? readReviewAiEnabled()
      ? "Empty means Unsorted: it goes to Review, where PM suggests a project."
      : "Empty means Unsorted: it waits in Review for you to file it."
    : projects && aliases && !known
      ? `PM makes a new project called “${name}”.`
      : known && known.toLowerCase() !== name.toLowerCase()
        ? `“${name}” is another name for “${known}”, so it goes there.`
        : "Empty it to leave the document Unsorted.";

  const titleHint = isNew ? "Leave it empty to use the first line." : undefined;
  const titleField = useFieldA11y({
    description: titleHint,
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
      title={isNew ? "Save the new document" : "Save as a new document"}
      helpId="document-editor-save"
      widthClassName="max-w-md"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {/* `aria-disabled` while it works, so the press doesn't lose its focus. */}
          <Button
            ref={saveButton}
            variant="primary"
            onClick={() => void submit()}
            aria-disabled={busy || undefined}
            disabled={tooLong}
          >
            {busy ? "Saving…" : "Save"}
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
            Title
          </label>
          <Input
            {...titleField.controlProps}
            data-autofocus
            value={title}
            readOnly={busy}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setTitle(e.target.value)}
          />
          {titleHint && (
            <p {...titleField.descriptionProps} className="text-xs text-ink4">
              {titleHint}
            </p>
          )}
          {titleOver && (
            <p {...titleField.errorProps} className="text-xs text-st-due">
              {TITLE_TOO_LONG}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <label {...projectField.labelProps} className="text-sm text-ink2">
            Project
          </label>
          <Input
            {...projectField.controlProps}
            list={listId}
            value={project}
            readOnly={busy}
            placeholder="Unsorted"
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
            <p {...projectField.descriptionProps} className="text-xs text-ink4">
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
