// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM watches for additions (#1513), for the places a watch is begun or ended: a document's
// right-click menu and an open folder in Documents, and the Assistant page in Settings, which lists them.

import { useEffect, useState } from "react";
import type { MenuItem } from "../kit/lib/contextMenu";
import { onAssistantChanged, onWatchChanged, watchList } from "./ipc";
import type { Document, Watch, Watching } from "./types";
import { say } from "../kit/lib/words";

/** What a press is about: something to watch, or a watch to end. */
export type WatchAsk =
  | { begin: "document"; document: number; name: string }
  | { begin: "folder"; folder: string; name: string }
  | { stop: Watch };

/** What is watched, kept up to date; null until PM has said, or when it can't. */
export function useWatching(): Watching | null {
  const [watching, setWatching] = useState<Watching | null>(null);
  useEffect(() => {
    let here = true;
    const read = () =>
      watchList()
        .then((now) => here && setWatching(now?.watches ? now : null))
        .catch(() => {});
    void read();
    const stops = [onWatchChanged(() => void read()), onAssistantChanged(() => void read())];
    return () => {
      here = false;
      for (const stop of stops) void stop.then((off) => off());
    };
  }, []);
  return watching;
}

/** The menu item of a document: begin or stop. None on what has no text of its own to come back to, and none
 *  on a document that is watched with its folder, where the folder is what to stop. */
export function watchItem(
  doc: Document,
  watching: Watching | null,
  ask: (what: WatchAsk) => void,
): MenuItem | null {
  if (!watching || !["vault", "index_only"].includes(doc.source_type)) return null;
  const own = watching.watches.find((w) => w.document === doc.id);
  if (own) return { label: say("Stop watching…"), onSelect: () => ask({ stop: own }) };
  const folder = doc.source_parent_folder_id;
  if (folder && watching.watches.some((w) => w.folder === folder)) return null;
  return {
    label: say("Watch for additions…"),
    onSelect: () => ask({ begin: "document", document: doc.id, name: doc.title }),
  };
}

/** The one folder at a source that `files` are all in. A folder on the page can stand for two of the same
 *  name, and then PM can't say which one to watch. */
export function sourceFolderOf(files: readonly Document[]): string | null {
  const [first, ...rest] = files.map((f) => f.source_parent_folder_id);
  return first && rest.every((id) => id === first) ? first : null;
}
