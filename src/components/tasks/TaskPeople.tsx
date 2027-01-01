// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who a task is for, or about (#1506): the names on its row, and the field that says so in its editor.

import { useEffect, useRef, useState } from "react";
import type { TaskPerson } from "../../lib/types";
import { PersonChip } from "../calendar/parts/PeopleOnEvent";
import { PersonPicker } from "../people/PersonPicker";
import { Button } from "../ui";
import { say, sayCommas } from "../../kit/lib/words";

/** How many names a row has room for. */
const ON_A_ROW = 2;

/** The names on a task's row: the first two, and how many more. A name opens its record where the page can. */
export function TaskNames({
  people,
  onOpenPerson,
}: {
  people: readonly TaskPerson[] | undefined;
  onOpenPerson?: (uid: string) => void;
}) {
  if (!people || people.length === 0) return null;
  const shown = people.slice(0, ON_A_ROW);
  const rest = people.slice(ON_A_ROW);
  const cls = "max-w-[9rem] shrink-0 truncate text-[0.6875rem] text-ink4";
  return (
    <>
      {shown.map((p) =>
        onOpenPerson ? (
          <button
            key={p.id}
            type="button"
            title={say("Open {name}", { name: p.name })}
            onClick={() => onOpenPerson(p.uid)}
            className={`${cls} hover:text-ink focus-visible:outline-2 focus-visible:outline-accent-text`}
          >
            👤 {p.name}
          </button>
        ) : (
          <span key={p.id} title={say("For or about {name}", { name: p.name })} className={cls}>
            👤 {p.name}
          </span>
        ),
      )}
      {rest.length > 0 && (
        <span title={sayCommas(rest.map((p) => p.name))} className={cls}>
          +{rest.length}
        </span>
      )}
    </>
  );
}

/** The editor's field: who is on the task, a way to take each off, and a small way to add one. It only holds
 *  the choice; the editor saves it with the rest. */
export function TaskPeopleField({
  people,
  onChange,
  labelClassName,
}: {
  people: readonly TaskPerson[];
  onChange: (people: TaskPerson[]) => void;
  labelClassName: string;
}) {
  const [adding, setAdding] = useState(false);
  // What closes or is taken off goes with its focus: back to "Add a person", which is always there.
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAdd = useRef(false);
  useEffect(() => {
    if (!focusAdd.current || !addRef.current) return;
    focusAdd.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) addRef.current.focus();
  });
  function change(next: TaskPerson[]) {
    focusAdd.current = true;
    setAdding(false);
    onChange(next);
  }
  return (
    <div data-help="task-people" role="group" aria-label={say("People")}>
      <span className={labelClassName}>{say("People")}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {people.map((p) => (
          <PersonChip
            key={p.id}
            name={p.name}
            removeLabel={say("Take {name} off this task", { name: p.name })}
            onRemove={() => change(people.filter((x) => x.id !== p.id))}
          />
        ))}
        {!adding && (
          <Button ref={addRef} variant="tertiary" size="xs" onClick={() => setAdding(true)}>
            {say("Add a person")}
          </Button>
        )}
      </div>
      {adding && (
        <div
          className="mt-1.5"
          onKeyDown={(e) => {
            // Escape closes the search, not the task with everything typed in it.
            if (e.key !== "Escape") return;
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            e.preventDefault();
            change([...people]);
          }}
        >
          <PersonPicker
            exclude={new Set(people.map((p) => p.id))}
            leaveOutYou
            label={say("Add a person to this task")}
            onPick={(p) => change([...people, { id: p.id, uid: p.uid, name: p.display_name }])}
          />
          <Button variant="tertiary" size="xs" className="mt-1" onClick={() => change([...people])}>
            {say("Cancel")}
          </Button>
        </div>
      )}
    </div>
  );
}
