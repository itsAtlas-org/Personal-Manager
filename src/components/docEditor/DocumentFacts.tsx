// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The top of the document editor: the title and the project, each changed right where it stands and
// saved with the text, and who wrote the document and when. For a document PM won't write over
// ("copy_only") they are only shown: Save as asks for the new one's.

import { type ReactNode, useDeferredValue, useId, useMemo, useRef } from "react";

import { openContextMenu } from "../../lib/contextMenu";
import {
  type DocumentSession,
  nameTooLong,
  NEW_TITLE,
  PROJECT_TOO_LONG,
  TITLE_TOO_LONG,
} from "../../lib/docEditor/session";
import {
  type Count,
  countMarkdown,
  countPage,
  countText,
  sayCharacters,
  sayWords,
} from "../../lib/docEditor/count";
import type { Spot } from "../../lib/docEditor/find";
import { formatDateOnly, formatDateTime, formatNumber } from "../../lib/format";
import { knownFacts, UNKNOWN, YOU } from "../../lib/sourceFacts";
import { IconButton, Input, useFieldA11y, VisuallyHidden } from "../ui";
import { useProjectPlace } from "./useProjectPlace";
import { say } from "../../kit/lib/words";

export function DocumentTitle({
  session,
  titleId,
  onEnter,
}: {
  session: DocumentSession;
  titleId: string;
  /** Enter: on to the text. */
  onEnter: () => void;
}) {
  const title = session.shownTitle;
  const over = nameTooLong(session.typedTitle);
  const field = useFieldA11y({ error: over ? TITLE_TOO_LONG : undefined });
  if (!session.canSave) {
    return (
      <h1 id={titleId} className="truncate font-head text-lg font-semibold text-ink" title={title}>
        {title}
      </h1>
    );
  }
  return (
    <>
      <VisuallyHidden>
        <h1 id={titleId}>{title}</h1>
        <label {...field.labelProps}>{say("Title")}</label>
      </VisuallyHidden>
      {/* Reads as the heading it is until it is pointed at. */}
      <input
        {...field.controlProps}
        type="text"
        value={session.typedTitle}
        placeholder={NEW_TITLE}
        title={session.namedElsewhere ? undefined : say("Click to change the title")}
        readOnly={session.saving != null || session.namedElsewhere}
        onChange={(e) => session.setTitle(e.target.value)}
        onBlur={() => {
          // A document that has a title can't be left without one.
          if (!session.typedTitle.trim() && session.title) session.setTitle(session.title);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
            return;
          }
          e.preventDefault();
          onEnter();
        }}
        className="-ml-2 w-full truncate rounded-[var(--radius-sm)] border border-transparent bg-transparent px-2 py-0.5 font-head text-lg font-semibold text-ink outline-none transition placeholder:text-ink3 hover:border-ink4 focus:border-accent-text focus:bg-surface"
      />
      {over && (
        <p {...field.errorProps} className="text-xs text-st-due">
          {TITLE_TOO_LONG}
        </p>
      )}
    </>
  );
}

const when = (iso: string) => (iso.includes("T") ? formatDateTime(iso) : formatDateOnly(iso));

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="whitespace-nowrap">
      {label} <span className="text-ink2">{children}</span>
    </span>
  );
}

/** How long the text is, and what is chosen of it. */
function Length({ session, cursor }: { session: DocumentSession; cursor: Spot }) {
  const state = session.rich?.state;
  // Behind the typing in a long document, never in its way.
  const doc = useDeferredValue(state?.doc);
  const plain = useDeferredValue(session.plain);
  const all = useMemo(() => (doc ? countPage(doc) : countMarkdown(plain)), [doc, plain]);
  const { from, to } = state ? state.selection : cursor;
  const text = state?.doc ?? session.plain;
  const some = useMemo((): Count | null => {
    if (from === to) return null;
    if (typeof text !== "string") return countPage(text, from, to);
    return countText(text.replace(/\r\n?/g, "\n").slice(from, to));
  }, [text, from, to]);
  return (
    <span
      title={
        some
          ? say("{characters} selected", { characters: sayCharacters(some.characters) })
          : sayCharacters(all.characters)
      }
    >
      {some
        ? say("{words} of {words2}", {
            words: formatNumber(some.words),
            words2: sayWords(all.words),
          })
        : sayWords(all.words)}
    </span>
  );
}

export function DocumentFacts({ session, cursor }: { session: DocumentSession; cursor: Spot }) {
  const { row, project, canSave } = session;
  const listId = useId();
  const box = useRef<HTMLInputElement>(null);
  const fresh = useRef(false);
  const { projects, note: noted } = useProjectPlace(project, row?.project);
  // About what a save will do. Where the document is filed already there is nothing to say.
  const note = session.id == null || session.refiled ? noted : null;
  const over = nameTooLong(project);
  const field = useFieldA11y(
    over ? { error: PROJECT_TOO_LONG } : { description: note ?? undefined },
  );
  const facts = row && knownFacts(row);
  const author = facts ? facts.author : YOU;
  const by = facts?.modifiedBy;
  const saved = session.dirty()
    ? say("Not saved yet")
    : session.id == null
      ? say("Nothing written yet")
      : say("Saved");
  /** Every project there is: what the box suggests is only what goes with the words in it. */
  function choose(button: HTMLElement) {
    const { left, bottom } = button.getBoundingClientRect();
    const at = { clientX: left, clientY: bottom + 4, preventDefault: () => {} };
    openContextMenu(
      at,
      say("Project"),
      ["", ...(projects ?? [])].map((name) => ({
        label: name || say("Unsorted"),
        checked: name === project.trim(),
        onSelect: () => session.setProject(name),
      })),
    );
  }
  // Where PM wrote the document there is nothing to say about what a save changes.
  const reason = row?.source_id?.startsWith("doc:") ? "" : session.policy.reason;

  return (
    <div className="mt-1.5 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink3">
        {canSave ? (
          <span className="flex items-center gap-1">
            <label {...field.labelProps} className="mr-1">
              {say("Project")}
            </label>
            <Input
              {...field.controlProps}
              ref={box}
              list={listId}
              value={project}
              readOnly={session.saving != null}
              placeholder={say("Unsorted")}
              style={{ width: "12rem", paddingBlock: "0.25rem" }}
              // The focus chooses the whole name, so typing takes its place. The end of the press that
              // gave it would put the cursor in it instead; a second press is for that.
              onMouseDown={() => (fresh.current = document.activeElement !== box.current)}
              onMouseUp={(e) => {
                if (fresh.current) e.preventDefault();
                fresh.current = false;
              }}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => session.setProject(e.target.value)}
            />
            <datalist id={listId}>
              {projects?.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <IconButton
              label={say("Choose a project")}
              title=""
              aria-haspopup="menu"
              disabled={session.saving != null}
              onClick={(e) => choose(e.currentTarget)}
            >
              <span aria-hidden>▾</span>
            </IconButton>
          </span>
        ) : (
          <Fact label={say("Project")}>{project || say("Unsorted")}</Fact>
        )}
        <Fact label={say("Author")}>{author ?? UNKNOWN}</Fact>
        {facts?.created && <Fact label={say("Created")}>{when(facts.created)}</Fact>}
        {facts?.updated && (
          <Fact label={say("Last edited")}>
            {by && by !== author
              ? say("{updated} by {by}", { updated: when(facts.updated), by })
              : when(facts.updated)}
          </Fact>
        )}
        <Length session={session} cursor={cursor} />
        <span>{saved}</span>
      </div>
      {over ? (
        <p {...field.errorProps} className="text-xs text-st-due">
          {PROJECT_TOO_LONG}
        </p>
      ) : (
        note &&
        canSave && (
          <p {...field.descriptionProps} className="text-xs text-ink3">
            {note}
          </p>
        )
      )}
      {reason && <p className="text-xs text-ink3">{reason}</p>}
    </div>
  );
}
