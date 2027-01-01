// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Uninstalling a mod (Mods spec §1.3 "Uninstall dialog"). The preview comes first and says, in the
// backend's counts, what leaves (the mod's own saved data, with its size, and its tab) and what
// stays (the tasks, milestones and notes it made). "Also delete what it made" is a choice that starts
// OFF: the mod's private storage goes with the mod either way, but what it made in the person's own
// lists is theirs until they say otherwise.
//
// The uninstall itself is a Mods action (lib/modActions): it runs to its end whether or not this
// dialog, or the Mods tab, is still on screen, and its follow-up (forgetting the mod's tab placement
// and folds on this device, saying what was removed) belongs to the action, not to this component.

import { useEffect, useRef, useState } from "react";
import { uninstallPreview } from "../../lib/ipc";
import { formatBytes } from "../../lib/format";
import { clearModError, useModActions } from "../../lib/modActions";
import { useModRows } from "../../lib/modRows";
import { failureText, type MapToEnd, type UninstallPreview } from "../../lib/modsTypes";
import { Button, Callout, Dialog } from "../ui";
import { ModName } from "./ModName";
import { modText } from "./modText";
import { uninstallAction } from "./uninstallActions";
import { keepChoiceOf, keepNotes, keptSentence, type KeepResult } from "./uninstallKeep";
import { uninstallNote } from "./uninstallNote";
import { NotesChoices, NotesStopped } from "./UninstallNotes";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

export function UninstallDialog({
  modId,
  onClose,
  refresh,
  onDone,
}: {
  modId: string;
  onClose: () => void;
  /** Read the rows again (the Mods tab's shared read). */
  refresh: () => Promise<void>;
  /** Called with what happened once the uninstall has worked, for a caller that has a place to say
   *  it (Settings → Storage, where the Mods tab's notes aren't on screen). */
  onDone?: (note: { warning: boolean; text: string }) => void;
}) {
  const [preview, setPreview] = useState<UninstallPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [alsoDelete, setAlsoDelete] = useState(false);
  // What PM kept of the map for it is of no use without it, and nobody's own work: this one starts on.
  const [alsoMap, setAlsoMap] = useState(true);
  // The Pinboard's notes (D9): both start on, and only the Pinboard has them to offer.
  const [saveNotes, setSaveNotes] = useState(true);
  const [saveBoard, setSaveBoard] = useState(true);
  const [phase, setPhase] = useState<KeepPhase>({ kind: "idle" });
  const stopRef = useRef(false);
  const { busy, errors } = useModActions();

  useEffect(() => {
    let cancelled = false;
    // A refusal from an earlier try belongs to that try; this dialog starts clean.
    clearModError(modId);
    uninstallPreview(modId)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setLoadError(failureText(e, say("PM couldn't work out what uninstalling would do.")));
      });
    return () => {
      cancelled = true;
    };
  }, [modId]);

  const keeping = phase.kind === "keeping";
  const working = busy.has(modId) || keeping;
  const error = errors.get(modId) ?? null;
  // The row's sentence says why the safety list removed it; the preview carries no reason.
  const { rows } = useModRows();
  const row = rows.find((r) => r.id === modId);
  const reason = row?.state.kind === "removed-by-safety-list" ? modText(row.state.text) : "";

  if (!preview) {
    return (
      <Dialog
        open
        title={say("Uninstall this mod?")}
        helpId="mods-uninstall"
        onClose={onClose}
        widthClassName="max-w-md"
        footer={
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
        }
      >
        <div className="mt-2 text-sm text-ink3">
          {loadError ? <Callout size="md">{loadError}</Callout> : say("Looking at what it has…")}
        </div>
      </Dialog>
    );
  }

  const { leaves, stays } = preview;
  const made = stays.tasks + stays.milestones + stays.documents;
  const goes: string[] = [];
  if (leaves.contentBytes > 0)
    goes.push(
      say("What it saved ({contentBytes})", { contentBytes: formatBytes(leaves.contentBytes) }),
    );
  if (leaves.documentDataBytes > 0) {
    goes.push(
      say("What it kept about your documents ({documentDataBytes})", {
        documentDataBytes: formatBytes(leaves.documentDataBytes),
      }),
    );
  }
  if (leaves.cacheBytes > 0)
    goes.push(
      say("Its temporary data ({cacheBytes})", { cacheBytes: formatBytes(leaves.cacheBytes) }),
    );
  if (leaves.filesBytes > 0)
    goes.push(say("Its files ({filesBytes})", { filesBytes: formatBytes(leaves.filesBytes) }));
  if (leaves.navTab)
    goes.push(say("Its tab in the sidebar, “{navTab}”", { navTab: modText(leaves.navTab) }));
  if (leaves.calendarOverlay) goes.push(say("Its calendar overlay"));
  if (leaves.focusPanel)
    goes.push(
      say("Its panel on Focus, “{focusPanel}”", { focusPanel: modText(leaves.focusPanel) }),
    );
  if (leaves.assistantThings)
    goes.push(
      say("What PM's assistant knows of it, “{assistantThings}”", {
        assistantThings: modText(leaves.assistantThings),
      }),
    );
  // The model isn't the mod's, and is a long download.
  if (leaves.voiceInput) {
    goes.push(
      say(
        "The microphone on PM's text boxes, and Talk on Focus. Speech models and voices stay: Settings → Storage removes them",
      ),
    );
  }
  if (leaves.voiceMeetings) {
    goes.push(
      say(
        "The Meetings tab. Stays: your meetings' documents, a recording that isn't one yet, and the speech model",
      ),
    );
  }

  function uninstall(name: string, kept: string | null) {
    const map = preview?.map != null && alsoMap;
    void uninstallAction(modId, name, made > 0 && alsoDelete, false, kept, map).then((r) => {
      void refresh();
      if (r.ok) {
        onDone?.(uninstallNote(name, r.value, kept));
        onClose();
      }
    });
  }

  // Keep what the person asked to keep, and only then uninstall. The keeping never uninstalls: a
  // failure, a Cancel between notes or a closed folder dialog ends here with nothing deleted.
  async function confirm() {
    if (!preview || working) return;
    const name = modText(preview.name);
    const choice = keepChoiceOf(preview.notes, saveNotes, saveBoard);
    if (choice.notes === "none" && !choice.board) return uninstall(name, null);
    stopRef.current = false;
    setPhase({ kind: "keeping", done: 0, total: null });
    const result = await keepNotes(modId, choice, {
      onProgress: (done, total) => setPhase({ kind: "keeping", done, total }),
      cancelled: () => stopRef.current,
    });
    if (result.kind === "stopped") {
      setPhase({ kind: "stopped", result });
      return;
    }
    setPhase({ kind: "idle" });
    uninstall(name, keptSentence(result));
  }

  return (
    <Dialog
      open
      tone="danger"
      title={
        <>
          {say("Uninstall")} <ModName name={preview.name} />?
        </>
      }
      helpId="mods-uninstall"
      onClose={working ? () => {} : onClose}
      widthClassName="max-w-md"
      footer={
        <>
          {keeping ? (
            // Stops between notes: the note being saved finishes, nothing is uninstalled.
            <Button
              variant="tertiary"
              onClick={() => {
                stopRef.current = true;
                setPhase((p) => (p.kind === "keeping" ? { ...p, stopping: true } : p));
              }}
              disabled={phase.stopping === true}
              data-autofocus
            >
              {phase.stopping ? say("Stopping…") : say("Cancel")}
            </Button>
          ) : (
            <Button variant="tertiary" onClick={onClose} disabled={working} data-autofocus>
              {say("Cancel")}
            </Button>
          )}
          <Button variant="danger" onClick={() => void confirm()} disabled={working}>
            {keeping
              ? say("Saving your notes…")
              : working
                ? say("Uninstalling…")
                : say("Uninstall")}
          </Button>
        </>
      }
    >
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-ink2">
        {preview.removedBySafetyList && (
          <div className="space-y-1">
            <p>
              {say(
                "PM's safety list switched this mod off. What it saved and what it made are still here until you remove them.",
              )}
            </p>
            {/* Why, in the backend's own sentence from the row (this dialog is also opened from
                Settings, where no strip or row says it). */}
            {reason && <p className="break-words text-ink3">{reason}</p>}
          </div>
        )}
        <div>
          <p className="font-medium text-ink">{say("What goes")}</p>
          {goes.length === 0 ? (
            <p className="text-ink3">{say("It hasn't saved anything.")}</p>
          ) : (
            <ul className="list-disc pl-5">
              {goes.map((g) => (
                <li key={g} className="break-words">
                  {g}
                </li>
              ))}
            </ul>
          )}
          <p className="pt-1 text-ink3">{say("What it saved can't be brought back.")}</p>
          {preview.map && (
            <label className="mt-2 flex items-start gap-2 text-ink">
              <input
                type="checkbox"
                className="mt-1 accent-[var(--accent)]"
                checked={alsoMap}
                disabled={working}
                onChange={(e) => setAlsoMap(e.target.checked)}
              />
              <span>{mapChoice(preview.map)}</span>
            </label>
          )}
        </div>
        <div>
          <p className="font-medium text-ink">{say("What stays")}</p>
          {made === 0 ? (
            <p className="text-ink3">{say("It hasn't made any tasks, milestones or notes.")}</p>
          ) : (
            <>
              <p>
                {say("{join} it made stay in PM, marked as made by it.", {
                  join: sayCommas(
                    [
                      stays.tasks > 0 ? sayCount(stays.tasks, "{n} task", "{n} tasks") : null,
                      stays.milestones > 0
                        ? sayCount(stays.milestones, "{n} milestone", "{n} milestones")
                        : null,
                      stays.documents > 0
                        ? sayCount(stays.documents, "{n} note", "{n} notes")
                        : null,
                    ].filter((x) => x !== null),
                  ),
                })}
              </p>
              <label className="mt-2 flex items-start gap-2 text-ink">
                <input
                  type="checkbox"
                  className="mt-1 accent-[var(--accent)]"
                  checked={alsoDelete}
                  disabled={working}
                  onChange={(e) => setAlsoDelete(e.target.checked)}
                />
                <span>
                  {say("Also delete what it made ({made}). This can't be undone.", {
                    made: sayCount(made, "{n} thing", "{n} things"),
                  })}
                </span>
              </label>
            </>
          )}
        </div>
        {stays.keptDocuments > 0 && (
          // Notes from before the mod existed: the person's own, kept whatever is chosen above.
          <p className="text-ink3">
            {say(
              "{keptDocuments} you saved before it was a mod stay in PM, and uninstalling never deletes them.",
              { keptDocuments: sayCount(stays.keptDocuments, "{n} note", "{n} notes") },
            )}
          </p>
        )}
        {preview.notes && (
          <NotesChoices
            plan={preview.notes}
            saveNotes={saveNotes}
            onSaveNotes={setSaveNotes}
            saveBoard={saveBoard}
            onSaveBoard={setSaveBoard}
            disabled={working}
          />
        )}
        {phase.kind === "keeping" && (
          <p className="text-ink" role="status">
            {phase.total === null
              ? say("Getting your notes ready…")
              : phase.total === 0
                ? say("Writing your files…")
                : say("Saving {total} of {total2}", {
                    total: Math.min(phase.done + 1, phase.total),
                    total2: phase.total,
                  })}
          </p>
        )}
        {phase.kind === "stopped" && <NotesStopped result={phase.result} />}
        {error && <Callout size="md">{error}</Callout>}
      </div>
    </Dialog>
  );
}

/** What ends for a mod that drew a map, as far as there is anything to end. The map is the computer's, so
 *  a mod in another vault loses it as well, and that is said. */
function mapChoice(map: MapToEnd): string {
  const { bytes, areas, areaBytes, listBytes, listComing, streaming, listUnread } = map;
  const everywhere = say("for every vault on this computer");
  const goes = [];
  if (bytes > 0)
    goes.push(say("the parts of the map PM kept ({bytes})", { bytes: formatBytes(bytes) }));
  const lists = [
    ...(listBytes > 0 ? [formatBytes(listBytes)] : []),
    ...(listComing ? [say("one is on its way")] : []),
  ];
  if (lists.length > 0)
    goes.push(say("the lists of postcodes and towns ({join})", { join: sayCommas(lists) }));
  if (areas > 0) {
    // One on a drive that isn't there now takes up nothing PM can see.
    const size = areaBytes > 0 ? ` (${formatBytes(areaBytes)})` : "";
    goes.push(
      areas === 1
        ? say("the map area you downloaded{size}, wherever you keep it", { size })
        : say("the {areas} map areas you downloaded{size}, wherever you keep them", {
            areas,
            size,
          }),
    );
  } else if (areaBytes > 0) {
    goes.push(
      say("what is left of map areas PM no longer lists ({areaBytes})", {
        areaBytes: formatBytes(areaBytes),
      }),
    );
  }
  if (listUnread) goes.push(say("a list of map areas PM couldn't read"));
  if (goes.length === 0) return say("Also stop streaming the map, {everywhere}", { everywhere });
  const last = goes.pop();
  const all = goes.length > 0 ? say("{join} and {last}", { join: sayCommas(goes), last }) : last;
  const stop = streaming
    ? say("{x} and stop streaming", { x: areas > 0 || goes.length > 0 ? "," : "" })
    : "";
  return say("Also delete {all}{stop}, {everywhere}", { all, stop, everywhere });
}

/** Where keeping the Pinboard's notes stands. `total` is null until the plan is read. */
type KeepPhase =
  | { kind: "idle" }
  | { kind: "keeping"; done: number; total: number | null; stopping?: boolean }
  | { kind: "stopped"; result: Extract<KeepResult, { kind: "stopped" }> };
