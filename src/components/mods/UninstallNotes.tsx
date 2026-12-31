// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Pinboard's part of the uninstall dialog (Mods spec D9; PR C, K5b): what PM offers to keep first,
// and what it says when keeping stopped. A note's title is the person's own text: it is drawn as React
// text, cleaned of invisible characters and clamped.

import type { NotesPlan } from "../../lib/modsTypes";
import { Callout } from "../ui";
import { modText } from "./modText";
import {
  BOARD_FILE_NOTE,
  MANY_NOTES,
  OLD_COPY,
  shownTitle,
  type KeepResult,
} from "./uninstallKeep";
import { say, sayCount } from "../../kit/lib/words";

export function NotesChoices({
  plan,
  saveNotes,
  onSaveNotes,
  saveBoard,
  onSaveBoard,
  disabled,
}: {
  plan: NotesPlan;
  saveNotes: boolean;
  onSaveNotes: (on: boolean) => void;
  saveBoard: boolean;
  onSaveBoard: (on: boolean) => void;
  disabled: boolean;
}) {
  if (plan.total === 0 && plan.boardBytes === 0) return null;
  const needsSaving = plan.toSave.length > 0;
  const asFiles = needsSaving && !plan.engineReady;
  return (
    <div className="space-y-2">
      <p className="font-medium text-ink">{say("Your notes")}</p>
      {plan.total > 0 && !needsSaving && (
        <p>
          {sayCount(
            plan.total,
            "Your note is already saved as documents, so they stay in Documents.",
            "All {n} of your notes are already saved as documents, so they stay in Documents.",
          )}
        </p>
      )}
      {needsSaving && (
        <label className="flex items-start gap-2 text-ink">
          <input
            type="checkbox"
            className="mt-1 accent-[var(--accent)]"
            checked={saveNotes}
            disabled={disabled}
            onChange={(e) => onSaveNotes(e.target.checked)}
          />
          <span>
            {asFiles
              ? say("Save my {total} as .md files in a folder", {
                  total: sayCount(plan.total, "{n} note", "{n} notes"),
                })
              : say("Save my {n} as documents first", {
                  n: sayCount(plan.toSave.length, "{n} note", "{n} notes"),
                })}
            <span className="block text-ink3">
              {asFiles
                ? say(
                    "PM's document engine isn't set up, so notes can't become documents yet. You choose the folder next.",
                  )
                : say(
                    "They go into Documents, already marked as reviewed. Notes already saved there are left alone.",
                  )}
            </span>
          </span>
        </label>
      )}
      {needsSaving && saveNotes && !asFiles && plan.toSave.length > MANY_NOTES && (
        <p className="text-ink3" role="note">
          {say(
            "That is a lot of notes. Saving them can take a few minutes, and you can stop between notes.",
          )}
        </p>
      )}
      {plan.unsaveable > 0 && (
        <p className="text-ink3">
          {sayCount(
            plan.unsaveable,
            "{unsaveable} can't be saved as a document (an unusual id). A copy of the whole board keeps it.",
            "{unsaveable} can't be saved as documents (an unusual id). A copy of the whole board keeps them.",
            { unsaveable: sayCount(plan.unsaveable, "{n} note", "{n} notes") },
          )}
        </p>
      )}
      {plan.boardBytes > 0 && (
        <label className="flex items-start gap-2 text-ink">
          <input
            type="checkbox"
            className="mt-1 accent-[var(--accent)]"
            checked={saveBoard}
            disabled={disabled}
            onChange={(e) => onSaveBoard(e.target.checked)}
          />
          <span>
            {say("Save a copy of my whole board as a file")}
            <span className="block text-ink3">
              {BOARD_FILE_NOTE} {OLD_COPY[plan.source]}
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

const SHOWN_SAVED = 8;

/** Why keeping stopped before the uninstall, and what was kept. Nothing was uninstalled. */
export function NotesStopped({ result }: { result: Extract<KeepResult, { kind: "stopped" }> }) {
  const { reason, saved, total, problem, failedNote, filesWritten } = result;
  let head: string;
  if (reason === "cancelled") head = say("You stopped it.");
  else if (reason === "no-folder") head = say("No folder was chosen.");
  else if (failedNote)
    head = say("PM couldn't save “{failedNote}”.", { failedNote: shownTitle(failedNote) });
  else head = say("PM couldn't keep your notes.");
  return (
    <Callout tone="warning" size="md" live>
      <p className="font-medium">{say("{head} Nothing was uninstalled.", { head })}</p>
      {problem && <p className="break-words">{modText(problem)}</p>}
      {filesWritten > 0 && (
        <p>
          {sayCount(filesWritten, "{n} file was written first.", "{n} files were written first.")}
        </p>
      )}
      {total > 0 && (
        <p>
          {sayCount(
            saved.length,
            "{n} of {total} was saved as documents first, and they stay. Press Uninstall to carry on from there: PM won't save those again.",
            "{n} of {total} were saved as documents first, and they stay. Press Uninstall to carry on from there: PM won't save those again.",
            { total: sayCount(total, "{n} note", "{n} notes") },
          )}
        </p>
      )}
      {saved.length > 0 && (
        <ul className="list-disc pl-5">
          {saved.slice(0, SHOWN_SAVED).map((n) => (
            <li key={n.key} className="break-words">
              {shownTitle(n)}
            </li>
          ))}
          {saved.length > SHOWN_SAVED && (
            <li>{say("and {x} more", { x: saved.length - SHOWN_SAVED })}</li>
          )}
        </ul>
      )}
    </Callout>
  );
}
