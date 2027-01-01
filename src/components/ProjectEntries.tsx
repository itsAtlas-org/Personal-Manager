// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A project page's part for watched documents (#1513): the entries filed here, each with the project to move
// it to, and what the work log says about this project. All of it is outside text, drawn as plain text.

import { useState } from "react";
import { fileEntries } from "../lib/ipc";
import type { EntriesInProject } from "../lib/types";
import { formatDate } from "../lib/format";
import { WORK_PARTS } from "../lib/entryFiling";
import { useReader } from "../lib/reader";
import { EntryLink } from "./EntriesToFile";
import { Button, Callout, Select } from "./ui";
import { say, sayWith } from "../kit/lib/words";

/** How many entries show before "Show all". */
const FIRST = 4;

export function ProjectEntriesPanel({ project, now }: { project: string; now: EntriesInProject }) {
  const { entries, work, projects } = now;
  const { openReaderById } = useReader();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function move(entry: number, to: string) {
    setBusy(true);
    setError(null);
    try {
      await fileEntries([{ entry, project: to || null }]);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const shown = all ? entries : entries.slice(0, FIRST);
  // An archived project isn't in the list, and its entries still say where they are.
  const places = projects.includes(project) ? projects : [project, ...projects];
  return (
    <div className="px-4 pb-3 pt-3 [overflow-wrap:anywhere]" data-help="project-entries">
      {entries.length > 0 && (
        <>
          <h2 className="pm-h3 font-head text-sm font-semibold text-ink">
            {say("From documents you watch")}
          </h2>
          {error && <Callout className="mt-2">{error}</Callout>}
          <ul className="mt-2 flex flex-col gap-3">
            {shown.map((e) => (
              <li key={e.id} className="text-xs text-ink3">
                <p className="text-sm text-ink2">{e.title}</p>
                {e.says && <p className="mt-0.5 text-ink2">{e.says}</p>}
                <p className="mt-0.5">
                  {e.document !== null ? (
                    <button
                      type="button"
                      onClick={() => openReaderById(e.document!)}
                      className="underline hover:text-ink"
                    >
                      {e.place}
                    </button>
                  ) : (
                    e.place
                  )}
                  {e.found_at
                    ? ` ${say("· found {foundAt}", { foundAt: formatDate(e.found_at) })}`
                    : ""}
                  {!e.by_person ? ` ${say("· filed by PM")}` : ""} <EntryLink link={e.link} />
                </p>
                <Select
                  compact
                  aria-label={say("Project of {title}", { title: e.title })}
                  value={project}
                  disabled={busy}
                  onChange={(ev) => void move(e.id, ev.target.value)}
                  className="mt-1 max-w-full"
                >
                  {places.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                  <option value="">{say("No project")}</option>
                </Select>
              </li>
            ))}
          </ul>
          {shown.length < entries.length && (
            <Button variant="tertiary" size="sm" onClick={() => setAll(true)}>
              {say("Show all {n}", { n: entries.length })}
            </Button>
          )}
        </>
      )}
      {work.map((log, i) => (
        <div key={log.document} className={entries.length > 0 || i > 0 ? "mt-4" : undefined}>
          <h2 className="pm-h3 font-head text-sm font-semibold text-ink">
            {say("Work in {x}", { x: log.app ?? say("other AI apps") })}
          </h2>
          {WORK_PARTS.map(({ part, label }) => {
            const lines = log.lines.filter((l) => l.part === part);
            return (
              lines.length > 0 && (
                <div key={part} className="mt-2">
                  <h3 className="text-xs text-ink3">{label}</h3>
                  <ul className="mt-0.5 flex flex-col gap-1 text-sm text-ink2">
                    {lines.map((l, at) => (
                      <li key={at}>
                        {l.text}
                        {l.since && (
                          <span className="text-xs text-ink3">
                            {" "}
                            {sayWith("since <span>{since}</span>", {
                              span: (c) => <span className="font-num">{c}</span>,
                              since: formatDate(l.since),
                            })}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )
            );
          })}
        </div>
      ))}
    </div>
  );
}
