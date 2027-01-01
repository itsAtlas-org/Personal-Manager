// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { getOneDriveScope, listOneDriveFolders, setOneDriveScope } from "../lib/ipc";
import type { OneDriveScope } from "../lib/types";
import { FolderPicker } from "./FolderPicker";
import { ReadWhat, type Reads } from "./ReadWhat";
import { say, sayWith } from "../kit/lib/words";

/**
 * Per-account OneDrive **scope** manager (Connectors → Drive). The personal OneDrive is indexed whole
 * by default (the efficient delta cursor); switch to "Choose folders" to index only the folders you
 * pick (everything inside, recursively — re-enumerated each sync). Everything stays index-only (a
 * pointer + summary, never the bytes). Scope changes **save automatically** (no Save button); the
 * account's **Sync now** then applies them (indexes newly-in-scope files, soft-removes — kept
 * findable, flagged source-missing — those that fell out of scope).
 *
 * The Drive sibling ({@link "./DriveSharedDrives"}) also lists shared drives; OneDrive has just the
 * one personal drive, so this is only the My-Drive-style whole/folders choice.
 */
export function OneDriveFolders({
  email,
  onSaved,
  inSetup = false,
}: {
  email: string;
  onSaved: () => void;
  /** No "Sync now" stands above it there. */
  inSetup?: boolean;
}) {
  const [scope, setScope] = useState<OneDriveScope | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Serialize auto-saves (see `commit`): writes go out in click order, and only the latest one drives
  // the "Saving…/Saved" flag so a burst of folder toggles can't land out of order or get stuck.
  const saveSeq = useRef(0);
  const saveChain = useRef<Promise<void>>(Promise.resolve());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setScope(await getOneDriveScope(email));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [email]);

  // Loader for the shared FolderPicker: OneDrive has one drive, so `null` (the picker's root) passes
  // straight through. Stable per email so the picker's lazy-load effects don't refire every render.
  const loadChildren = useCallback(
    (parentId: string | null) => listOneDriveFolders(email, parentId),
    [email],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (loading || scope == null) {
    return (
      <p className="mt-2 text-xs text-ink4">
        {error ?? say("Loading scope…")}
        {error && (
          <button type="button" onClick={load} className="ml-2 underline">
            {say("Retry")}
          </button>
        )}
      </p>
    );
  }

  const whole = scope.folders == null;

  // Persist on every change — there's no Save button. Optimistically updates local state, then writes
  // through the serialized chain. Scope only takes effect on the next "Sync now"; saving never syncs.
  const commit = (next: OneDriveScope) => {
    setScope(next);
    setError(null);
    setSaving(true);
    const seq = ++saveSeq.current;
    saveChain.current = saveChain.current
      .catch(() => {})
      .then(() => setOneDriveScope(email, next))
      .then(() => {
        if (seq !== saveSeq.current) return; // a newer save is in flight; let it own the UI
        setSaving(false);
        onSaved();
      })
      .catch((e) => {
        if (seq !== saveSeq.current) return;
        setSaving(false);
        setError(String(e));
      });
  };

  // No folders is how "nothing" is kept: OneDrive has no switch of its own. Another answer resets any
  // excludes (they only mean anything alongside chosen folders).
  const setReads = (reads: Reads) => {
    if (reads === "folders" && !whole) return;
    commit({ folders: reads === "all" ? null : [], exclude: [] });
  };

  return (
    <div className="mt-2 space-y-3" data-help="settings-onedrive-scope">
      <ReadWhat
        label={say("What PM reads of OneDrive")}
        reads={whole ? "all" : (scope.folders ?? []).length > 0 ? "folders" : "nothing"}
        onChange={(reads) => setReads(reads)}
        all={say("All of OneDrive")}
        allLine={say("Every file, also if there are thousands. It can take hours.")}
        nothingLine={
          inSetup
            ? say("You can choose later, in Settings.")
            : say("Files PM read before stay findable, marked as gone from here.")
        }
      >
        <FolderPicker
          loadChildren={loadChildren}
          selected={scope.folders ?? []}
          excluded={scope.exclude ?? []}
          onChange={({ selected, excluded }) => commit({ folders: selected, exclude: excluded })}
        />
      </ReadWhat>

      {error && <p className="text-xs text-st-due">{error}</p>}

      {!inSetup && (
        <p className="text-[0.6875rem] text-ink4">
          {saving
            ? sayWith("Saving…. Applied next time you <span>Sync now</span> above.", {
                span: (c) => <span className="text-ink3">{c}</span>,
              })
            : sayWith("Changes saved. Applied next time you <span>Sync now</span> above.", {
                span: (c) => <span className="text-ink3">{c}</span>,
              })}
        </p>
      )}
    </div>
  );
}
