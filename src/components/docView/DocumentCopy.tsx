// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's copy of a cloud file, in the reader: that there is one, and a way to have it as an ordinary file. For a
// video or an archive, which PM can't show, that is what its copy is for.

import { useEffect, useState } from "react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { documentCopy, saveDocumentCopy } from "../../lib/ipc";
import type { Document, DocumentCopyHere } from "../../lib/types";
import { formatBytes, formatWhen } from "../../lib/format";
import { say } from "../../kit/lib/words";

/** What the file is called. An exported one, such as a Google Doc's, has no extension of its own. */
function nameOf(title: string, ext: string): string {
  const name = title.replace(/[\\/:*?"<>|]/g, "-");
  return !ext || name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`;
}

/** Nothing without a copy. */
export function DocumentCopy({ doc }: { doc: Document }) {
  const [here, setHere] = useState<DocumentCopyHere | null>(null);
  const [saving, setSaving] = useState<"busy" | "done" | { failed: string } | null>(null);
  useEffect(() => {
    let gone = false;
    documentCopy(doc.id)
      .then((copy) => void (!gone && setHere(copy)))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [doc.id]);
  if (!here) return null;

  const save = async () => {
    try {
      const path = await saveFileDialog({
        title: say("Save PM’s copy of this file"),
        defaultPath: nameOf(doc.title, here.ext),
      });
      if (!path) return;
      setSaving("busy");
      await saveDocumentCopy(doc.id, path);
      setSaving("done");
    } catch (e) {
      setSaving({ failed: String(e) });
    }
  };
  return (
    <p className="mt-1 text-xs text-ink3">
      {say("PM has a copy on this computer, from {when} ({size}).", {
        when: formatWhen(here.kept_at),
        size: formatBytes(here.size),
      })}{" "}
      <button
        type="button"
        className="text-accent-text hover:brightness-110 disabled:opacity-60"
        disabled={saving === "busy"}
        onClick={() => void save()}
      >
        {saving === "busy" ? say("Saving…") : say("Save it as a file…")}
      </button>{" "}
      <span role="status">
        {saving === "done" && say("Saved.")}
        {saving != null && typeof saving === "object" && saving.failed}
      </span>
    </p>
  );
}
