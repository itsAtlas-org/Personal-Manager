// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A project page's people (#1506): a row each that opens their record, and a small way to add one. With
// nobody linked it is that one button, with no heading and no empty box. Adding and removing are the same
// link a person's own record makes, and change neither the person nor the project.

import { useEffect, useMemo, useRef, useState } from "react";
import { linkPersonProject, unlinkPersonProject } from "../lib/ipc";
import { errorWords, secondaryLine } from "../lib/people";
import type { PersonRow } from "../lib/types";
import { PersonPicker } from "./people/PersonPicker";
import { YouBadge } from "./people/YouBadge";
import { Button } from "./ui";
import { say } from "../kit/lib/words";

/** How many people show before "Show all". */
const FIRST = 6;

interface Props {
  project: string;
  people: readonly PersonRow[];
  /** Read them again, after a change made here. */
  refresh: () => Promise<void>;
  /** Opens a person's record; without it a name is only a name. */
  onOpenPerson?: (uid: string) => void;
  /** People can be added and taken off here. Glance, which only shows, can't. */
  canChange: boolean;
}

export function ProjectPeoplePanel({ project, people, refresh, onOpenPerson, canChange }: Props) {
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const on = useMemo(() => new Set(people.map((p) => p.id)), [people]);

  // What closes or is taken off goes with its focus: back to "Add a person", which is always there.
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAdd = useRef(false);
  useEffect(() => {
    if (!focusAdd.current || !addRef.current) return;
    focusAdd.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) addRef.current.focus();
  });

  async function change(write: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setFailed("");
    try {
      await write();
      focusAdd.current = true;
      setAdding(false);
      await refresh();
    } catch (e) {
      setFailed(errorWords(e));
    } finally {
      setBusy(false);
    }
  }

  function close() {
    focusAdd.current = true;
    setAdding(false);
  }

  const shown = all ? people : people.slice(0, FIRST);
  return (
    <div className="px-[min(1rem,6.5%)] pb-3 pt-3" data-help="project-people">
      {people.length > 0 && (
        <>
          <h2 className="pm-h3 font-head text-sm font-semibold text-ink">{say("People")}</h2>
          <ul aria-label={say("People in this project")} className="mt-2 flex flex-col gap-0.5">
            {shown.map((p) => (
              <li
                key={p.id}
                className="group flex min-w-0 items-center gap-1.5 rounded-[var(--radius-sm)] hover:bg-surface"
              >
                <Name person={p} onOpen={onOpenPerson && (() => onOpenPerson(p.uid))} />
                {canChange && (
                  <button
                    type="button"
                    aria-label={say("Take {name} off this project", { name: p.display_name })}
                    title={say("Take {name} off this project", { name: p.display_name })}
                    aria-disabled={busy || undefined}
                    onClick={() => void change(() => unlinkPersonProject(p.id, project))}
                    className="shrink-0 px-1.5 py-1 text-ink3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent-text"
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          {shown.length < people.length && (
            <Button variant="tertiary" size="sm" onClick={() => setAll(true)}>
              {say("Show all {n}", { n: people.length })}
            </Button>
          )}
        </>
      )}
      {canChange &&
        (adding ? (
          <div
            className={people.length > 0 ? "mt-2" : undefined}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              e.preventDefault();
              close();
            }}
          >
            <PersonPicker
              exclude={on}
              leaveOutYou
              label={say("Add a person to this project")}
              onPick={(p) => void change(() => linkPersonProject(p.id, project))}
            />
            <Button variant="tertiary" size="sm" className="mt-1" onClick={close}>
              {say("Cancel")}
            </Button>
          </div>
        ) : (
          <Button ref={addRef} variant="tertiary" size="sm" onClick={() => setAdding(true)}>
            {say("Add a person")}
          </Button>
        ))}
      {/* Always there (empty, it takes no room), so a screen reader hears it. */}
      <p role="status" className="text-xs text-st-due [overflow-wrap:anywhere]">
        {failed}
      </p>
    </div>
  );
}

function Name({ person, onOpen }: { person: PersonRow; onOpen?: () => void }) {
  const beside = secondaryLine(person);
  const words = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-head text-sm text-ink2">{person.display_name}</span>
        {person.is_me && <YouBadge />}
      </span>
      {beside && <span className="block truncate text-xs text-ink3">{beside}</span>}
    </>
  );
  const box = "min-w-0 flex-1 rounded-[var(--radius-sm)] px-2 py-1 text-left";
  if (!onOpen) return <div className={box}>{words}</div>;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={say("Open {name}", { name: person.display_name })}
      className={`${box} focus-visible:outline-2 focus-visible:outline-accent-text`}
    >
      {words}
    </button>
  );
}
