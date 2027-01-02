// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The right-click menu of a document row, one builder for the Documents tab and a project's file list
// (the same `Document`, the same dialog to delete it). Every item but the two Copy ones repeats
// something the row or the reader already offers and calls that handler, so the confirm and the
// gating stay in one place: Delete… opens the existing "Delete this file?" question and never deletes.
// The row keeps its own Delete and Edit buttons, which only show on hover or focus, so the menu is a
// shortcut and not the only way to them. An item the row doesn't offer is left out, never greyed.
//
// The Copy items are new: the row has no copy button. They speak through `copyViaHost` ("Copied"),
// and the rows' keyboard route is the Menu key or Shift+F10 on the focused row.

import { copyViaHost, type MenuItem } from "../kit/lib/contextMenu";
import { openSource } from "./ipc";
import type { Document } from "./types";
import { say } from "../kit/lib/words";

export interface DocumentMenuHandlers {
  /** Open the reader on the document. */
  open: () => void;
  /** Open the project page of the document's home project. Left out, no "Open project". */
  openProject?: (project: string) => void;
  /** Open the document in the editor. Offered on the kinds the editor can open to change or to copy, in
   *  PM's vault or where they live; it says so itself when it can't. */
  editText?: () => void;
  /** Open the row's inline editor for its project and importance (the Documents tab's Edit button,
   *  which only shows with the learning tools on). Absent where the row has no such editor. */
  edit?: () => void;
  /** Say yes to a file that waits to be reviewed. Absent where the row has no Approve. */
  approve?: () => void;
  /** Import a Google Sheet fully. Absent while an import runs, as the row's button is disabled. */
  importFully?: () => void;
  /** Watch it for additions, or stop (`watchItem`). Absent where it can't be watched. */
  watch?: MenuItem | null;
  /** Track a spreadsheet's rows as milestones (`trackItem`). Absent where there are none to track. */
  track?: MenuItem | null;
  /** Ask "Delete this file?"; the dialog does the delete. */
  askDelete: () => void;
}

/** Whether the row can go to the document's source: an indexed file or page that is still there. The
 *  reader's own button is looser (it also shows for a missing source, where it fails); the menu
 *  leaves the item out instead of offering a dead one. */
export function hasOpenableSource(doc: Document): boolean {
  return (
    doc.source_type === "index_only" && !!doc.external_ref && doc.source_state !== "source_missing"
  );
}

/** Whether "Import fully" applies: a Google Sheet that is only indexed (its link points at
 *  /spreadsheets/) and still at its source. The Documents row's button uses the same test. */
export function canImportFully(doc: Document): boolean {
  return hasOpenableSource(doc) && !!doc.external_ref?.includes("/spreadsheets/");
}

/** Open the document's source the way the reader's button does (a failure is the system's to
 *  show, and the reader swallows it too). */
export function openDocumentSource(doc: Document): void {
  void openSource(doc.id).catch(() => {});
}

/** A connected document PM may be able to edit where it lives: a Word file, a Google Doc or a text file, by
 *  its name or its address. The editor knows for sure, and says why when it can't. */
const editableThere = (doc: Document): boolean =>
  doc.source_type === "index_only" &&
  [doc.title, doc.external_ref ?? ""].some(
    (name) =>
      /\.(docx|md|markdown|txt)$/i.test(name) ||
      name.startsWith("https://docs.google.com/document/"),
  );

/** The menu's accessible name: "Chat <title>" for a saved chat, else "Document <title>". */
export function documentMenuLabel(doc: Document): string {
  return `${doc.source_type === "chat" ? say("Chat") : say("Document")} ${doc.title}`;
}

export function documentMenuItems(doc: Document, h: DocumentMenuHandlers): MenuItem[] {
  const isLocal = doc.source_id?.startsWith("local:") ?? false;
  const project = doc.project?.trim();
  const openProject = h.openProject;
  const link = doc.external_ref && /^https?:\/\//i.test(doc.external_ref) ? doc.external_ref : null;
  const edit = h.edit;
  return [
    { label: doc.source_type === "chat" ? say("Open chat") : say("Open"), onSelect: h.open },
    ...(h.editText && (doc.source_type === "vault" || editableThere(doc))
      ? // Not "Edit": what may be done with the text is only known once its file has been read.
        [{ label: say("Open in the editor"), onSelect: h.editText } satisfies MenuItem]
      : []),
    ...(hasOpenableSource(doc)
      ? [
          {
            label: isLocal ? say("Show in folder") : say("Open source"),
            onSelect: () => openDocumentSource(doc),
          } satisfies MenuItem,
        ]
      : []),
    ...(project && project !== "Unsorted" && openProject
      ? [
          {
            label: say("Open project {project}", { project }),
            onSelect: () => openProject(project),
          } satisfies MenuItem,
        ]
      : []),
    { kind: "separator" },
    ...(h.approve ? [{ label: say("Approve"), onSelect: h.approve } satisfies MenuItem] : []),
    ...(edit
      ? [{ label: say("Change project or importance"), onSelect: edit } satisfies MenuItem]
      : []),
    ...(canImportFully(doc) && h.importFully
      ? [{ label: say("Import fully"), onSelect: h.importFully } satisfies MenuItem]
      : []),
    ...(h.watch ? [h.watch] : []),
    ...(h.track ? [h.track] : []),
    { kind: "separator" },
    { label: say("Copy title"), onSelect: () => copyViaHost(doc.title, say("Title copied")) },
    ...(link
      ? [
          {
            label: say("Copy link"),
            onSelect: () => copyViaHost(link, say("Link copied")),
          } satisfies MenuItem,
        ]
      : []),
    { kind: "separator" },
    { label: say("Delete…"), danger: true, onSelect: h.askDelete },
  ];
}
