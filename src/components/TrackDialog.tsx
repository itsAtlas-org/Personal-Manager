// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Choosing how the rows of a spreadsheet become milestones (#1706): which tab, which column is what, what each
// status means, and the project. PM fills in what it takes the columns for, and nothing happens before the
// press. The same dialog changes the choice later.

import { useEffect, useId, useState } from "react";
import { MILESTONE_STATUSES } from "../kit/lib/milestoneStatus";
import { say, sayCount } from "../kit/lib/words";
import { listProjects, trackedLook, trackedSave } from "../lib/ipc";
import { projectName } from "../lib/projectName";
import type { TrackAsk } from "../lib/tracking";
import type { MilestoneStatus, TrackedMapping, TrackedPart, TrackedTaken } from "../lib/types";
import { realProject } from "../lib/useReviewQueue";
import { Button, Callout, Dialog, Field, Input, Select } from "./ui";

/** As many as PM tracks of one list at a time (`tracked::ROWS_MOST`). */
const ROWS_MOST = 300;

const NO_CHOICE: TrackedMapping = {
  title: "",
  status: null,
  date: null,
  project: null,
  statuses: {},
};

const wanted = (part: TrackedPart) => !!(part.guess?.status || part.guess?.date);

/** The tab to begin with: the one asked for, one PM tracks, or the first that looks like a list. */
function firstOf(parts: TrackedPart[], asked: string | undefined): TrackedPart | undefined {
  return (
    parts.find((p) => p.part === asked) ??
    parts.find((p) => p.tracked) ??
    parts.find(wanted) ??
    parts[0]
  );
}

export function TrackDialog({ ask, onClose }: { ask: TrackAsk; onClose: () => void }) {
  const [parts, setParts] = useState<TrackedPart[] | null>(null);
  const [part, setPart] = useState<TrackedPart | null>(null);
  const [mapping, setMapping] = useState<TrackedMapping>(NO_CHOICE);
  const [project, setProject] = useState(ask.project ?? "");
  const [projects, setProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState<TrackedTaken | null>(null);
  const listId = useId();

  function choose(next: TrackedPart | undefined) {
    setPart(next ?? null);
    setMapping(next?.tracked?.mapping ?? next?.guess ?? NO_CHOICE);
    setProject(next?.tracked?.project ?? ask.project ?? "");
  }

  useEffect(() => {
    let here = true;
    trackedLook(ask.document)
      .then((found) => {
        if (!here) return;
        setParts(found);
        choose(firstOf(found, ask.part));
      })
      .catch((e) => here && setError(String(e)));
    listProjects()
      .then((names) => here && setProjects(names))
      .catch(() => {});
    return () => {
      here = false;
    };
    // The dialog is about one spreadsheet for as long as it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask.document]);

  const columns = part?.columns ?? [];
  const values = columns.find((c) => c.name === mapping.status)?.values ?? [];
  const meaning = (value: string, guess: MilestoneStatus) => mapping.statuses[value] ?? guess;
  const done = values
    .filter((v) => meaning(v.value, v.progress) === "done")
    .reduce((n, v) => n + v.rows, 0);
  const open = (part?.rows ?? 0) - done;
  const to = realProject(project);

  async function save() {
    if (!part || !to) return;
    setBusy(true);
    setError(null);
    try {
      // Every meaning that was on screen is the person's choice, the ones they left as they were too.
      const statuses = Object.fromEntries(
        values.map((v) => [v.value, meaning(v.value, v.progress)]),
      );
      const choice = { ...mapping, statuses: { ...mapping.statuses, ...statuses } };
      setTaken(await trackedSave(ask.document, part.part, to, choice));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const column = (
    label: string,
    key: "status" | "date" | "project",
    fits: (c: TrackedPart["columns"][number]) => boolean,
    description?: string,
  ) => (
    <Field label={label} description={description}>
      {(a11y) => (
        <Select
          {...a11y}
          value={mapping[key] ?? ""}
          disabled={busy}
          onChange={(e) => setMapping({ ...mapping, [key]: e.target.value || null })}
        >
          <option value="">{say("None")}</option>
          {columns
            .filter((c) => fits(c) || c.name === mapping[key])
            .map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
        </Select>
      )}
    </Field>
  );

  const tracked = part?.tracked ?? null;
  return (
    <Dialog
      open
      className="w-full max-w-lg"
      title={tracked ? say("Change how it is tracked") : say("Track the rows as milestones?")}
      onClose={busy ? () => {} : onClose}
      footer={
        taken ? (
          <Button variant="primary" onClick={onClose}>
            {say("Close")}
          </Button>
        ) : (
          <>
            <Button variant="tertiary" onClick={onClose} disabled={busy}>
              {say("Cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => void save()}
              disabled={busy || !part || !mapping.title || !to}
            >
              {busy ? say("Reading…") : tracked ? say("Save") : say("Track")}
            </Button>
          </>
        )
      }
    >
      <p className="mt-2 text-sm font-medium text-ink [overflow-wrap:anywhere]">{ask.name}</p>
      {taken ? (
        <div role="status" className="mt-2 flex flex-col gap-2 text-sm text-ink2">
          <p>
            {taken.made > 0
              ? sayCount(
                  taken.made,
                  "1 row is a milestone in {project} now.",
                  "{n} rows are milestones in {project} now.",
                  { project: projectName(to ?? "") },
                )
              : say("Saved. No new milestones were needed.")}
          </p>
          <p>
            {say(
              "PM reads the spreadsheet again after a sync finds it changed. The project's page shows when that was, and lets you stop.",
            )}
          </p>
        </div>
      ) : (
        <div className="mt-2 flex flex-col gap-3 text-sm text-ink2" data-help="track-rows">
          {!parts && !error && <p role="status">{say("Reading the spreadsheet…")}</p>}
          {parts && !part && <p>{say("There is no table in it that PM can read.")}</p>}
          {part && (
            <>
              <p>
                {say(
                  "Each row that isn't done becomes a milestone, and changes with its row. What you change in PM stays until that row changes. PM never writes in the spreadsheet.",
                )}
              </p>
              {parts && parts.length > 1 && (
                <Field label={say("Tab")}>
                  {(a11y) => (
                    <Select
                      {...a11y}
                      value={part.part}
                      disabled={busy}
                      onChange={(e) => choose(parts.find((p) => p.part === e.target.value))}
                    >
                      {parts.map((p) => (
                        <option key={p.part} value={p.part}>
                          {p.part}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              <Field label={say("Project")}>
                {(a11y) => (
                  <>
                    <Input
                      {...a11y}
                      list={listId}
                      value={project}
                      disabled={busy}
                      onChange={(e) => setProject(e.target.value)}
                    />
                    <datalist id={listId}>
                      {projects
                        .filter((p) => realProject(p))
                        .map((p) => (
                          <option key={p} value={p} />
                        ))}
                    </datalist>
                  </>
                )}
              </Field>
              <Field label={say("Name of each milestone")}>
                {(a11y) => (
                  <Select
                    {...a11y}
                    value={mapping.title}
                    disabled={busy}
                    onChange={(e) => setMapping({ ...mapping, title: e.target.value })}
                  >
                    {mapping.title === "" && <option value="">{say("Choose a column")}</option>}
                    {columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.examples.length > 0 ? `${c.name} (${c.examples.join(", ")})` : c.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {column(say("Deadline"), "date", (c) => c.dates > 0)}
              {column(say("Status"), "status", (c) => c.values.length > 0)}
              {values.length > 0 && (
                <fieldset>
                  <legend>{say("What each status means")}</legend>
                  <ul className="mt-1 max-h-80 divide-y divide-rule overflow-y-auto border-y border-rule">
                    {values.map((v) => (
                      <li key={v.value} className="flex items-center gap-2 px-1 py-1">
                        <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">
                          {v.value || say("(empty)")}{" "}
                          <span className="font-num text-xs text-ink3">{v.rows}</span>
                        </span>
                        <Select
                          compact
                          aria-label={say("What {status} means", {
                            status: v.value || say("(empty)"),
                          })}
                          value={meaning(v.value, v.progress)}
                          disabled={busy}
                          onChange={(e) =>
                            setMapping({
                              ...mapping,
                              statuses: {
                                ...mapping.statuses,
                                [v.value]: e.target.value as MilestoneStatus,
                              },
                            })
                          }
                        >
                          {MILESTONE_STATUSES.map((s) => (
                            <option key={s.value} value={s.value}>
                              {s.label}
                            </option>
                          ))}
                        </Select>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}
              {column(
                say("Each row's own project"),
                "project",
                (c) => c.filled > 0 && c.name !== mapping.title,
                say(
                  "Only names of projects you have count. The other rows go to the project above.",
                ),
              )}
              <p className="text-ink3">
                {done > 0
                  ? say("{open} of {rows} rows aren't done. The done ones are left out.", {
                      open,
                      rows: part.rows,
                    })
                  : sayCount(part.rows, "1 row.", "{n} rows.")}
              </p>
              {open > ROWS_MOST && !tracked && (
                <Callout tone="warning" live={false}>
                  {say(
                    "PM tracks at most {most} rows of one list at a time. Choose which status means Done, so that fewer are left.",
                    { most: ROWS_MOST },
                  )}
                </Callout>
              )}
              {part.cut && (
                <Callout tone="warning" live={false}>
                  {say("The list is too long for PM to read all of it. It tracks the first rows.")}
                </Callout>
              )}
            </>
          )}
        </div>
      )}
      {error && <Callout className="mt-3">{error}</Callout>}
    </Dialog>
  );
}
