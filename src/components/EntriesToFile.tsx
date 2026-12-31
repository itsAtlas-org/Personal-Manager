// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The watched documents' part of To review, in Documents (#1513): the new entries PM suggests a project for, and the names in
// the work log that are no project's. An entry is outside text, drawn as plain text.

import { useState } from "react";
import { fileEntries, workNameIs } from "../lib/ipc";
import type { EntriesWaiting, EntryDecision, EntryFiling, WorkName } from "../lib/types";
import { formatDate } from "../lib/format";
import { siteOf } from "../lib/entryFiling";
import { Button, Callout, Card, Select } from "./ui";
import { say, sayAs } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

/** The link of an entry, named by the site it goes to. */
export function EntryLink({ link }: { link: string | null }) {
  if (!link) return null;
  return (
    <a href={link} target="_blank" rel="noreferrer" className="underline hover:text-ink">
      {say("Open {link}", { link: siteOf(link) })}
    </a>
  );
}

export function EntriesToFile({ waiting }: { waiting: EntriesWaiting }) {
  const { entries, names, projects } = waiting;
  // What the user chose, over the suggestion. "" is no project yet.
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const projectOf = (e: EntryFiling) => {
    const project = chosen[e.id] ?? e.project ?? "";
    return projects.includes(project) ? project : "";
  };
  const ready = entries.filter((e) => projectOf(e));

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const file = (decisions: EntryDecision[]) => void run(() => fileEntries(decisions));

  return (
    <section aria-labelledby="review-watched" className="mb-8" data-help="review-watched">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="review-watched" className="pm-h2">
          {say("From documents you watch")}
        </h2>
        {ready.length > 1 && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => file(ready.map((e) => ({ entry: e.id, project: projectOf(e) })))}
          >
            {ready.length === entries.length
              ? say("File all")
              : say("File {n} with a project", { n: ready.length })}
          </Button>
        )}
      </div>
      {error && <Callout className="mt-3">{error}</Callout>}
      <ul className="mt-3 flex flex-col gap-3">
        {names.map((n) => (
          <NameRow
            key={n.name}
            name={n}
            projects={projects}
            busy={busy}
            onSay={(project) => void run(() => workNameIs(n.name, project))}
          />
        ))}
        {entries.map((e) => (
          <li key={e.id}>
            <Card className="p-4 [overflow-wrap:anywhere]">
              <h3 className="text-sm font-semibold text-ink">{e.title}</h3>
              {e.says && <p className="mt-1 text-sm text-ink2">{e.says}</p>}
              {e.why && (
                <p className="mt-1 text-xs text-ink3">{say("Why for me: {why}", { why: e.why })}</p>
              )}
              <p className="mt-1 text-xs text-ink3">
                {[e.place, e.found_at && say("found {date}", { date: formatDate(e.found_at) })]
                  .filter(Boolean)
                  .join(" · ")}{" "}
                <EntryLink link={e.link} />
              </p>
              <p className="mt-2 text-xs text-ink3">
                {e.project
                  ? say("PM suggests {project}{x}", {
                      project: projectName(e.project),
                      x: e.reason ? `: ${e.reason}` : ".",
                    })
                  : say("PM has no suggestion for this one.")}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <ProjectSelect
                  label={say("Project for {title}", { title: e.title })}
                  value={projectOf(e)}
                  projects={projects}
                  disabled={busy}
                  onChange={(project) => setChosen((c) => ({ ...c, [e.id]: project }))}
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || !projectOf(e)}
                  onClick={() => file([{ entry: e.id, project: projectOf(e) }])}
                >
                  {sayAs("put it in a project", "File")}
                </Button>
                <Button
                  size="sm"
                  variant="tertiary"
                  disabled={busy}
                  title={say(
                    "File it in no project. It stays in the document and in the Watching list.",
                  )}
                  onClick={() => file([{ entry: e.id, project: null }])}
                >
                  {say("Leave out")}
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProjectSelect({
  label,
  value,
  projects,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  projects: string[];
  disabled: boolean;
  onChange: (project: string) => void;
}) {
  return (
    <Select
      compact
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="max-w-full"
    >
      <option value="">{say("Choose a project")}</option>
      {projects.map((p) => (
        <option key={p} value={p}>
          {projectName(p)}
        </option>
      ))}
    </Select>
  );
}

/** How many of a name's lines are shown to tell which work it is. */
const LINES = 3;

function NameRow({
  name,
  projects,
  busy,
  onSay,
}: {
  name: WorkName;
  projects: string[];
  busy: boolean;
  onSay: (project: string | null) => void;
}) {
  const [project, setProject] = useState("");
  return (
    <li>
      <Card className="p-4 [overflow-wrap:anywhere]">
        <h3 className="text-sm font-semibold text-ink">
          {say("Which project is “{name}”?", { name: name.name })}
        </h3>
        <p className="mt-1 text-xs text-ink3">
          {say(
            "The work log uses this name. Say it once, and what it says about it is on that project's page from then on.",
          )}
        </p>
        <ul className="mt-2 list-disc pl-5 text-sm text-ink2">
          {name.lines.slice(0, LINES).map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ProjectSelect
            label={say("Project for {name}", { name: name.name })}
            value={projects.includes(project) ? project : ""}
            projects={projects}
            disabled={busy}
            onChange={setProject}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !projects.includes(project)}
            onClick={() => onSay(project)}
          >
            {say("Save")}
          </Button>
          <Button size="sm" variant="tertiary" disabled={busy} onClick={() => onSay(null)}>
            {say("None of them")}
          </Button>
        </div>
      </Card>
    </li>
  );
}
