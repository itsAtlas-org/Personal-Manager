// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The meetings PM has written down, on the left of the Meetings page. Choosing one shows its notes beside
// the list. They are documents like any other, so a row can do what a row of the Documents tab can.
//
// The page is drawn again several times a second while PM records, and this only when a meeting changes.

import { memo, useRef, useState, type KeyboardEvent } from "react";

import { openContextMenu, wantsAppMenu } from "../../lib/contextMenu";
import { editDocument } from "../../lib/docEditor/shown";
import { documentMenuItems, documentMenuLabel } from "../../lib/documentMenu";
import { dayHeading, mailTime } from "../../lib/mail";
import { projectName } from "../../lib/projectName";
import { useReader } from "../../lib/reader";
import type { Document, RecordedMeeting } from "../../lib/types";
import { realProject } from "../../lib/useReviewQueue";
import { DeleteDocumentButton, DeleteDocumentDialog } from "../DeleteDocumentDialog";
import { cn } from "../ui/cn";
import { say } from "../../kit/lib/words";

export const MeetingList = memo(function MeetingList({
  meetings,
  shown,
  onShow,
  onDeleted,
}: {
  meetings: readonly RecordedMeeting[];
  /** The one whose notes are shown, by its document. */
  shown: number | null;
  onShow: (document: number) => void;
  onDeleted: () => void;
}) {
  const { onOpenProject } = useReader();
  const [deleting, setDeleting] = useState<Document | null>(null);
  const list = useRef<HTMLUListElement>(null);

  /** The arrow keys walk the rows; Enter opens the one with focus, as any button. */
  function onKeyDown(e: KeyboardEvent) {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.ctrlKey || e.metaKey || e.altKey)
      return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-meeting]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    rows[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  const now = new Date();
  let day = "";
  return (
    <>
      <ul
        ref={list}
        aria-label={say("Your meetings")}
        data-help="meetings-list"
        onKeyDown={onKeyDown}
        className="m-0 list-none p-0"
      >
        {meetings.map(({ began, document: doc }) => {
          const heading = dayHeading(began, now);
          const newDay = heading !== day;
          day = heading;
          const on = doc.id === shown;
          const project = realProject(doc.project);
          return (
            <li key={doc.id}>
              {newDay && (
                <h3 className="px-4 pb-1 pt-3 text-xs font-semibold text-ink3">{heading}</h3>
              )}
              <div
                data-active={on ? "" : undefined}
                onContextMenu={(e) => {
                  if (!wantsAppMenu(e)) return;
                  openContextMenu(
                    e,
                    documentMenuLabel(doc),
                    documentMenuItems(doc, {
                      open: () => onShow(doc.id),
                      openProject: onOpenProject,
                      editText: () => void editDocument(doc),
                      askDelete: () => setDeleting(doc),
                    }),
                    { withFallback: true },
                  );
                }}
                className={cn(
                  "pm-people-row group flex items-center gap-2 border-b border-border py-2 pl-4 pr-2",
                  on ? "bg-accent-soft" : "hover:bg-surface",
                )}
              >
                <button
                  type="button"
                  data-meeting={doc.id}
                  aria-current={on ? "true" : undefined}
                  onClick={() => onShow(doc.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-ink" title={doc.title}>
                      {doc.title}
                    </span>{" "}
                    <span className="shrink-0 text-xs text-ink3">{mailTime(began)}</span>
                  </span>
                  {project && (
                    <span className="block truncate text-xs text-ink3">{projectName(project)}</span>
                  )}
                </button>
                <DeleteDocumentButton onClick={() => setDeleting(doc)} />
              </div>
            </li>
          );
        })}
      </ul>
      {deleting && (
        <DeleteDocumentDialog
          doc={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={onDeleted}
        />
      )}
    </>
  );
});
