// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Delete a project (board card #573). The sibling of MergeProjectDialog, and deliberately heavier:
// a merge MOVES everything to a place you chose, while this can destroy files, chats and the whole
// activity history with no in-app undo.
//
// So the user chooses what happens to each kind of content rather than getting one fixed policy,
// the counts are computed live from the rows the delete will actually touch, and the confirmation
// is type-the-project-name. Milestones are the one thing with no choice — there is nowhere sensible
// to move a dated milestone whose project is gone — so the dialog warns about them explicitly
// instead of pretending it's a decision. Tasks are the opposite fixed case: they are the user's
// to-dos, so they always stay, without a project, and the dialog says so.

import { useEffect, useState } from "react";
import { deleteProject, deleteProjectPreview } from "../lib/ipc";
import type {
  ChatDisposition,
  DeletePreview,
  FileDisposition,
  NameDisposition,
  NameFate,
} from "../lib/types";
import { Button, Callout, Dialog, RadioChoice } from "./ui";
import { say, sayCount, sayWith } from "../kit/lib/words";

/** What becomes of the name where the user has no say in it. */
function nameOutcome(project: string, fate: Exclude<NameFate, { kind: "choice" }>): string {
  if (fate.kind === "freed") {
    return say(
      "Another project has this name with different capital letters, so the name is only set free, and a later document spelled exactly this way can start a new project.",
    );
  }
  if (fate.owner === "Unsorted") {
    return say(
      "“{project}” already points to your inbox and stays that way, so a future document naming it files to Unsorted.",
      { project },
    );
  }
  return say(
    "“{project}” is also another name for “{owner}” and stays that way, so a future document naming it files there.",
    { project, owner: fate.owner },
  );
}

export function DeleteProjectDialog({
  project,
  onClose,
  onDeleted,
}: {
  project: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [files, setFiles] = useState<FileDisposition>("unsorted");
  const [chats, setChats] = useState<ChatDisposition>("global");
  const [name, setName] = useState<NameDisposition>("unsorted");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    deleteProjectPreview(project)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  // Confirm against the CANONICAL name for the same reason the merge does: the name the user
  // clicked may be an alias, and the canonical is what actually identifies the project.
  const expected = preview?.canonical ?? "";
  const confirmed = expected.length > 0 && typed.trim() === expected;

  async function run() {
    if (!confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteProject(project, { files, chats, name });
      onDeleted();
      onClose();
    } catch (e: unknown) {
      setError(String(e));
      setBusy(false);
    }
  }

  const destructive = files === "delete" || chats === "delete";

  return (
    <Dialog
      open
      onClose={() => (busy ? undefined : onClose())}
      widthClassName="max-w-lg"
      title={say("Delete “{project}”", { project })}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose} disabled={busy}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" onClick={() => void run()} disabled={!confirmed || busy}>
            {busy ? say("Deleting…") : say("Delete project")}
          </Button>
        </>
      }
    >
      {loadError && (
        <p role="alert" className="mt-3 text-sm text-st-due">
          {loadError}
        </p>
      )}

      {preview && (
        <>
          <p className="mt-2 text-sm leading-relaxed text-ink3">
            {sayWith(
              "This project holds <b>{files}</b>, <b>{chats}</b>, <b>{milestones}</b> and <b>{tasks}</b>.",
              {
                b: (c) => <span className="font-medium text-ink2">{c}</span>,
                files: sayCount(preview.files, "{n} file", "{n} files"),
                chats: sayCount(preview.chats, "{n} chat", "{n} chats"),
                milestones: sayCount(preview.milestones, "{n} milestone", "{n} milestones"),
                tasks: sayCount(preview.tasks, "{n} task", "{n} tasks"),
              },
            )}{" "}
            {preview.name_fate.kind === "choice"
              ? say("Choose what happens to its files, chats and name.")
              : say("Choose what happens to its files and chats.")}
          </p>

          <fieldset className="mt-4">
            <legend className="text-xs font-medium text-ink3">{say("Its files")}</legend>
            <RadioChoice
              name="files"
              value="unsorted"
              current={files}
              onSelect={setFiles}
              label={say("Move to Unsorted")}
              detail={say("Kept and still searchable; they wait under To review in Documents.")}
              disabled={busy}
            />
            <RadioChoice
              name="files"
              value="delete"
              current={files}
              onSelect={setFiles}
              label={say("Delete them")}
              detail={say(
                "Removes the files from your vault and from search. Files indexed from Google Drive or OneDrive are only unlinked from PM — the originals there are never touched.",
              )}
              disabled={busy}
            />
          </fieldset>

          <fieldset className="mt-3">
            <legend className="text-xs font-medium text-ink3">{say("Its chats")}</legend>
            <RadioChoice
              name="chats"
              value="global"
              current={chats}
              onSelect={setChats}
              label={say("Keep as general chats")}
              detail={say("They stay in your history, just no longer tied to a project.")}
              disabled={busy}
            />
            <RadioChoice
              name="chats"
              value="delete"
              current={chats}
              onSelect={setChats}
              label={say("Delete them")}
              detail={say("The conversations and their saved transcripts are removed.")}
              disabled={busy}
            />
          </fieldset>

          {preview.name_fate.kind === "choice" ? (
            <fieldset className="mt-3">
              <legend className="text-xs font-medium text-ink3">{say("Its name")}</legend>
              <RadioChoice
                name="pname"
                value="unsorted"
                current={name}
                onSelect={setName}
                label={say("Send anything naming it to Unsorted")}
                detail={say(
                  "If this name turns up in a future document, it files to your inbox instead of quietly recreating the project.",
                )}
                disabled={busy}
              />
              <RadioChoice
                name="pname"
                value="free"
                current={name}
                onSelect={setName}
                label={say("Free the name")}
                detail={say(
                  "The name is available again; a future document naming it starts a brand-new project.",
                )}
                disabled={busy}
              />
            </fieldset>
          ) : (
            <div className="mt-3">
              <p className="text-xs font-medium text-ink3">{say("Its name")}</p>
              <p className="mt-1 text-sm leading-relaxed text-ink3">
                {nameOutcome(preview.canonical, preview.name_fate)}
              </p>
            </div>
          )}

          {/* Not a choice — so it is stated, not offered. `live={false}`: this is consequence
                prose that is present at mount, not a failure that appeared. */}
          <Callout as="p" size="md" body="ink" live={false} className="mt-4 text-ink2">
            {preview.milestones > 0
              ? sayCount(
                  preview.milestones,
                  "Its {n} milestone will be deleted, along with its deadlines, manual priority and the record of when you worked on it.",
                  "Its {n} milestones will be deleted, along with its deadlines, manual priority and the record of when you worked on it.",
                )
              : say(
                  "Its milestones will be deleted, along with its deadlines, manual priority and the record of when you worked on it.",
                )}{" "}
            {destructive
              ? say(
                  "There is no way to undo this from inside PM, and deleted files and chats cannot be recovered.",
                )
              : say("There is no way to undo this from inside PM.")}
            {preview.tasks > 0 && (
              <>
                {preview.milestones > 0
                  ? ` ${sayCount(preview.tasks, "Its {n} task stays, without a project, and a deadline that followed one of its milestones goes back to the task's own date.", "Its {n} tasks stay, without a project, and a deadline that followed one of its milestones goes back to the task's own date.")}`
                  : ` ${sayCount(preview.tasks, "Its {n} task stays, without a project.", "Its {n} tasks stay, without a project.")}`}
              </>
            )}{" "}
            {say("Its meetings stay in your calendar, no longer linked.")}
          </Callout>

          <label className="mt-4 block text-xs text-ink3" htmlFor="delete-confirm">
            {sayWith("Type <span>{canonical}</span> to confirm", {
              span: (c) => <span className="font-medium text-ink2">{c}</span>,
              canonical: preview.canonical,
            })}
          </label>
          <input
            data-dictation="off"
            id="delete-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            className="mt-1 w-full rounded-[var(--radius-sm)] border border-ink4 bg-transparent px-2 py-1 text-sm text-ink outline-none focus:border-accent-text"
          />
        </>
      )}

      {error && (
        <Callout as="p" size="md" className="mt-3">
          {error}
        </Callout>
      )}
    </Dialog>
  );
}
