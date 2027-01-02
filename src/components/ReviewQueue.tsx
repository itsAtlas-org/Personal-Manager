// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Documents tab's "To review" view: every file that waits for a yes, one line each, with what PM
// suggests filled in. Its other views show the same files among the rest (`DocumentsView`); what a file
// would be filed as, and the filing itself, is `useReviewQueue`'s for both.

import { Fragment, useId, useState, type MouseEvent as ReactMouseEvent } from "react";
import { openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { formatDate } from "../lib/format";
import { IMPORTANCE_LEVELS } from "../lib/importance";
import { useReader } from "../lib/reader";
import { useTrackOffers, type TrackAsk } from "../lib/tracking";
import { reviewRowMenuItems } from "../lib/reviewMenu";
import type { ReviewEdit } from "../lib/reviewProposals";
import type { Document, EntriesWaiting, Importance } from "../lib/types";
import { realProject, type ReviewQueue as Queue } from "../lib/useReviewQueue";
import { useDepth } from "../theme";
import { ChatBadge } from "./ChatBadge";
import { DocumentBreadcrumb } from "./DocumentBreadcrumb";
import { EntriesToFile } from "./EntriesToFile";
import { LongRows } from "./LongRows";
import { TagEditor } from "./TagEditor";
import { Button, cn, Explain, Input, Select } from "./ui";
import { projectName } from "../lib/projectName";
import { RunHint } from "./mods/TickRow";
import { keepUnmarked, useTickRun } from "../kit/lib/useTickRun";
import { say, sayCount, sayWith } from "../kit/lib/words";

/** About how tall a line is, until the first ones have been measured. */
const ROW_PX = 58;
const keyOf = (doc: Document) => doc.id;
const gap = (ref: (el: HTMLElement | null) => void, height: number) => (
  <li ref={ref} aria-hidden style={{ height }} />
);

/** As tall as a text field, so that a line's fields and its button share one middle. */
const FIELD = "min-h-[calc(2.25rem+2px)]";

/** The columns, once the list is wide enough for them; narrower, the fields go under the title. The
 *  button's width is fixed so that "Saving…" moves nothing. */
const COLUMNS =
  "@min-[52rem]:grid @min-[52rem]:grid-cols-[minmax(0,1fr)_10rem_7.5rem_minmax(11rem,0.45fr)_5.5rem] @min-[52rem]:gap-x-3";

interface Props {
  queue: Queue;
  /** The new entries of watched documents that wait too. */
  watched: EntriesWaiting | null;
  /** Ask how a spreadsheet's rows are to be tracked. */
  onTrack: (ask: TrackAsk) => void;
  /** The id of the list of project names a Project field offers. */
  projectList: string;
  /** Settings, at AI & Models. */
  onOpenSettings: () => void;
}

export function ReviewQueue({ queue, watched, onTrack, projectList, onOpenSettings }: Props) {
  const { waiting, main, low, approvable, filing, busy, aiEnabled, aiError } = queue;
  const [showLow, setShowLow] = useState(false);
  const sheets = useTrackOffers(waiting);
  // The file whose "the rest of its folder too" question is open, and which of the others are ticked.
  const [folder, setFolder] = useState<{ id: number; ticked: ReadonlySet<number> } | null>(null);

  if (waiting.length === 0 && !watched) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center">
        <h2 className="pm-h2">{say("Every document is sorted.")}</h2>
        <p className="text-sm text-ink3">{say("New files wait here once PM has read them.")}</p>
      </div>
    );
  }

  const heldBack = waiting.length - approvable.length;
  const filingAll = filing.size > 0 && approvable.every((d) => filing.has(d.id));

  // One line of a folder offers the rest of it: the first that names their project.
  const offers = new Set<number>();
  const offered = new Set<string>();
  for (const doc of showLow ? [...main, ...low] : main) {
    const project = realProject(queue.valueOf(doc).project);
    if (!project || !doc.source_parent_folder_id) continue;
    const key = `${doc.source_type}\n${doc.source_parent_folder_id}\n${project}`;
    if (offered.has(key)) continue;
    offered.add(key);
    offers.add(doc.id);
  }

  function row(doc: Document) {
    const siblings = queue.siblingsOf(doc);
    const value = queue.valueOf(doc);
    const project = realProject(value.project);
    const asked = folder?.id === doc.id ? folder : null;
    return (
      <Fragment>
        <Row
          doc={doc}
          value={value}
          why={queue.proposalOf(doc.id)?.reasoning}
          suggesting={aiEnabled && !aiError}
          awaiting={queue.awaiting(doc.id)}
          filing={filing.has(doc.id)}
          projectList={projectList}
          others={project ? siblings.length : 0}
          offers={offers.has(doc.id) && !asked}
          onTrack={
            sheets.has(doc.id)
              ? () => onTrack({ document: doc.id, name: doc.title, project })
              : undefined
          }
          onChange={(patch) => queue.change(doc, patch)}
          onApprove={() => void queue.approve([doc])}
          onFolder={() => setFolder({ id: doc.id, ticked: new Set(siblings.map((d) => d.id)) })}
        />
        {asked && project && (
          <FolderQuestion
            doc={doc}
            project={project}
            siblings={siblings}
            ticked={asked.ticked}
            busy={filing.size > 0}
            onTick={(ids, on) => {
              const ticked = new Set(asked.ticked);
              for (const id of ids)
                if (on) ticked.add(id);
                else ticked.delete(id);
              setFolder({ id: doc.id, ticked });
            }}
            onApprove={() => {
              setFolder(null);
              void queue.approve([doc, ...siblings.filter((d) => asked.ticked.has(d.id))], project);
            }}
            onCancel={() => setFolder(null)}
          />
        )}
      </Fragment>
    );
  }

  return (
    <div className="@container">
      {waiting.length > 0 && (
        <section aria-label={say("Files to review")}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex items-center gap-1.5">
              <p className="text-sm text-ink2">
                {busy
                  ? sayCount(
                      waiting.length,
                      "1 file waits for your yes · PM is suggesting…",
                      "{n} files wait for your yes · PM is suggesting…",
                    )
                  : sayCount(
                      waiting.length,
                      "1 file waits for your yes",
                      "{n} files wait for your yes",
                    )}
              </p>
              <Explain title={say("What waits here?")}>
                <p>
                  {say(
                    "New files wait here until you say which project they belong to, how much they matter and what to tag them.",
                  )}
                </p>
                <p>
                  {say(
                    "Approve files one at a time, or all of them at once. In All files, Folders and Projects, a file with a dot before its project is waiting too, and you can approve it there.",
                  )}
                </p>
                <p>
                  {say(
                    "When you change a suggestion, PM learns from it. You can also teach it in the Teach tab.",
                  )}
                </p>
              </Explain>
            </div>
            <div className="flex items-center gap-2">
              {aiEnabled && (
                <Button
                  variant="tertiary"
                  size="sm"
                  onClick={() => void queue.suggestAgain()}
                  disabled={busy || filing.size > 0}
                  data-help="review-repropose"
                  title={say("Ask the AI again for every file here")}
                >
                  {say("Suggest again")}
                </Button>
              )}
              {/* Never dead for the length of a long sync: it files what is ready and says how many. */}
              <Button
                variant="primary"
                size="sm"
                onClick={() => void queue.approve(approvable)}
                disabled={approvable.length === 0 || filing.size > 0}
                title={
                  heldBack === 0
                    ? undefined
                    : approvable.length === 0
                      ? say("Waiting for AI suggestions…")
                      : say("{heldBack} still waiting on a suggestion", { heldBack })
                }
                data-help="review-approve-all"
              >
                {filingAll
                  ? say("Saving…")
                  : heldBack > 0
                    ? say("Approve {n} ready", { n: approvable.length })
                    : sayCount(waiting.length, "Approve all", "Approve all {n}")}
              </Button>
            </div>
          </div>

          {!aiEnabled && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3 border-y border-rule py-2">
              <div className="flex min-w-0 flex-1 basis-60 items-center gap-1">
                <p className="min-w-0 text-sm text-ink2">
                  {say(
                    "PM can suggest a project, tags and importance for each file. A cloud model is sent the file’s text and may charge for it.",
                  )}
                </p>
                <Explain title={say("What do AI suggestions do?")}>
                  <p>
                    {say(
                      "They save time when you bring in a lot of files. You can always set the fields yourself and approve.",
                    )}
                  </p>
                  <p>
                    {say("They use your background AI model, chosen in Settings → AI & Models.")}
                  </p>
                </Explain>
              </div>
              <Button variant="secondary" size="sm" onClick={queue.enableAi}>
                {say("Turn on AI")}
              </Button>
            </div>
          )}
          {aiEnabled && aiError && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3 border-y border-rule py-2 text-sm text-ink2">
              <p className="min-w-0 flex-1 basis-60">
                {say("No AI available right now. You can still file by hand.")}{" "}
                <span className="text-ink3">{say("(The reason: {aiError}.)", { aiError })}</span>
              </p>
              <Button variant="tertiary" size="sm" onClick={onOpenSettings}>
                {say("Open Settings")}
              </Button>
            </div>
          )}

          <div className="pm-doc-pane text-sm">
            <div
              aria-hidden
              className={cn(
                "hidden border-b border-border px-1 py-1.5 text-xs font-semibold text-ink3",
                COLUMNS,
              )}
            >
              <span>{say("Title")}</span>
              <span>{say("Project")}</span>
              <span>{say("Importance")}</span>
              <span>{say("Tags")}</span>
            </div>
            <ul>
              <LongRows items={main} rowKey={keyOf} rowPx={ROW_PX} gap={gap}>
                {row}
              </LongRows>
            </ul>
            {low.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setShowLow((v) => !v)}
                  aria-expanded={showLow}
                  data-help="review-autofiled"
                  className="w-full border-b border-rule px-1 py-2 text-left text-sm font-semibold text-ink3 hover:text-ink"
                >
                  {sayWith("<span>{x}</span> Low importance ({n})", {
                    span: (c) => <span aria-hidden>{c}</span>,
                    x: showLow ? "▾" : "▸",
                    n: low.length,
                  })}
                </button>
                {showLow && (
                  <ul>
                    <LongRows items={low} rowKey={keyOf} rowPx={ROW_PX} gap={gap}>
                      {row}
                    </LongRows>
                  </ul>
                )}
              </>
            )}
          </div>
        </section>
      )}
      {watched && (
        <div className={waiting.length > 0 ? "mt-8" : undefined}>
          <EntriesToFile waiting={watched} />
        </div>
      )}
    </div>
  );
}

function Row({
  doc,
  value,
  why,
  suggesting,
  awaiting,
  filing,
  projectList,
  others,
  offers,
  onTrack,
  onChange,
  onApprove,
  onFolder,
}: {
  doc: Document;
  value: ReviewEdit;
  /** Why the model suggests this. */
  why?: string;
  /** Suggestions are on and working, so a file without one says so. */
  suggesting: boolean;
  awaiting: boolean;
  filing: boolean;
  projectList: string;
  /** How many other waiting files of its folder could go with it; 0 until it has a real project. */
  others: number;
  /** This line says so. The right-click menu does on every line. */
  offers: boolean;
  /** Its columns look like a list of things with a status or a deadline. */
  onTrack?: () => void;
  onChange: (patch: Partial<ReviewEdit>) => void;
  onApprove: () => void;
  onFolder: () => void;
}) {
  const { showPower } = useDepth();
  const { openReader, current } = useReader();
  const [showWhy, setShowWhy] = useState(false);
  const whyId = useId();
  const disabled = awaiting || filing;

  // A right-click on the line, or the Menu key or Shift+F10 on anything in it. The two text fields keep
  // the system's menu.
  const onMenu = (e: ReactMouseEvent) => {
    if (!wantsAppMenu(e)) return;
    openContextMenu(
      e,
      say("Review {title}", { title: doc.title }),
      reviewRowMenuItems(doc.title, {
        open: () => openReader(doc),
        approve: disabled ? undefined : onApprove,
        applyFolder: others > 0 && !disabled ? onFolder : undefined,
        applyCount: others,
      }),
      { withFallback: true },
    );
  };

  return (
    <li
      onContextMenu={onMenu}
      data-help="review-row"
      className={cn(
        "pm-waits flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-rule px-1 py-2 hover:bg-surface",
        COLUMNS,
        current?.id === doc.id && "bg-accent-soft",
      )}
    >
      <div className="min-w-0 basis-full">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openReader(doc)}
            className="min-w-0 truncate text-left text-ink hover:text-accent-text"
            title={say("Open “{title}”", { title: doc.title })}
          >
            {doc.title}
          </button>
          {doc.source_type === "chat" && <ChatBadge />}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-3 text-xs text-ink3">
          <DocumentBreadcrumb doc={doc} className="min-w-0" />
          {showPower && (
            <span className="shrink-0 font-num">
              {say("Ingested {ingestedAt}", { ingestedAt: formatDate(doc.ingested_at) })}
            </span>
          )}
          {why ? (
            <button
              type="button"
              onClick={() => setShowWhy((v) => !v)}
              aria-expanded={showWhy}
              aria-controls={whyId}
              data-help="review-why"
              title={say("Why PM suggests this")}
              className="shrink-0 underline-offset-2 hover:text-ink hover:underline"
            >
              {showWhy ? say("Hide why") : say("Why?")}
            </button>
          ) : awaiting ? (
            <span className="shrink-0">{say("Awaiting a suggestion…")}</span>
          ) : (
            suggesting && <span className="shrink-0">{say("No suggestion")}</span>
          )}
        </div>
        {why && showWhy && (
          <p id={whyId} className="mt-1.5 text-sm text-ink2 [overflow-wrap:anywhere]">
            {why}
          </p>
        )}
        {onTrack && (
          <button
            type="button"
            onClick={onTrack}
            data-help="review-track"
            className="mt-1.5 block max-w-full text-left text-xs text-accent-text hover:brightness-110"
          >
            {say("Its rows have a status or a deadline. Track them as milestones…")}
          </button>
        )}
        {offers && others > 0 && (
          <button
            type="button"
            onClick={onFolder}
            disabled={disabled}
            data-help="review-apply-folder"
            className="mt-1.5 max-w-full text-left text-xs text-accent-text hover:brightness-110 disabled:opacity-50"
          >
            {say("Approve this and {others} more from {x} for {project}…", {
              others,
              x: doc.source_parent_folder_name ?? say("this folder"),
              project: projectName(value.project.trim()),
            })}
          </button>
        )}
      </div>
      <div className="w-40 @min-[52rem]:w-auto" data-help="review-project">
        <Input
          list={projectList}
          aria-label={say("Project for {title}", { title: doc.title })}
          value={projectName(value.project)}
          onChange={(e) => onChange({ project: e.target.value })}
        />
      </div>
      <div data-help="review-importance">
        <ImportanceSelect
          label={say("Importance of {title}", { title: doc.title })}
          value={value.importance}
          onChange={(importance) => onChange({ importance })}
        />
      </div>
      <div
        className={cn("flex min-w-0 flex-1 basis-40 items-center", FIELD)}
        data-help="review-tags"
      >
        <TagEditor
          tags={value.tags}
          onChange={(tags) => onChange({ tags })}
          label={say("Add a tag to {title}", { title: doc.title })}
        />
      </div>
      <Button
        variant="secondary"
        size="sm"
        onClick={onApprove}
        disabled={disabled}
        className="mt-1.5 shrink-0"
        data-help="review-approve-one"
        aria-label={say("Approve {title}", { title: doc.title })}
        title={
          awaiting
            ? say("Waiting for this file's suggestion")
            : say("File just this document with the values shown")
        }
      >
        {filing ? say("Saving…") : say("Approve")}
      </Button>
    </li>
  );
}

/** Importance in the width of a column. A file nobody rated has none, and can't be set back to it. */
function ImportanceSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Importance;
  onChange: (value: Importance) => void;
}) {
  return (
    <Select
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value as Importance)}
      className={cn("w-28 @min-[52rem]:w-full", FIELD)}
    >
      {value === null && <option value="">{say("Not set")}</option>}
      {IMPORTANCE_LEVELS.map((level) => (
        <option key={level} value={level}>
          {level[0].toUpperCase() + level.slice(1)}
        </option>
      ))}
    </Select>
  );
}

/** "The rest of this folder too?": the folder's other waiting files, all ticked. They go to the line's
 *  project, each keeping its own tags and importance. No AI. */
function FolderQuestion({
  doc,
  project,
  siblings,
  ticked,
  busy,
  onTick,
  onApprove,
  onCancel,
}: {
  doc: Document;
  project: string;
  siblings: Document[];
  ticked: ReadonlySet<number>;
  busy: boolean;
  onTick: (ids: readonly number[], on: boolean) => void;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const count = siblings.filter((d) => ticked.has(d.id)).length;
  const run = useTickRun(
    siblings.map((d) => d.id),
    onTick,
  );
  return (
    <li
      className="pm-waits border-b border-rule bg-surface px-3 py-3"
      data-help="review-folder-panel"
    >
      <p className="text-sm text-ink2">
        {sayWith("File this one and the ticked files from <span>{x}</span> in", {
          span: (c) => <span className="font-medium">{c}</span>,
          x: doc.source_parent_folder_name ?? say("this folder"),
        })}{" "}
        <span className="font-medium text-accent-text">{project}</span>:
      </p>
      <ul className="mt-2 flex max-h-48 flex-col gap-1 overflow-y-auto">
        {siblings.map((d) => (
          <li key={d.id}>
            <label onMouseDown={keepUnmarked} className="flex items-center gap-2 text-sm text-ink2">
              <input
                type="checkbox"
                checked={ticked.has(d.id)}
                onChange={(e) => run.tick(e, d.id, e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span className="truncate">{d.title}</span>
            </label>
          </li>
        ))}
      </ul>
      <RunHint of={siblings.length} />
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="tertiary" size="sm" onClick={onCancel}>
          {say("Cancel")}
        </Button>
        <Button variant="primary" size="sm" onClick={onApprove} disabled={busy || count === 0}>
          {say("Approve {x} files", { x: count + 1 })}
        </Button>
      </div>
    </li>
  );
}
