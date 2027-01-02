// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a day can be given, and what the five moods are called: names, order, groups, and what is gone from the
// list. Each change is done at once. What was picked on some day is never lost by it.

import { useState, type FormEvent } from "react";

import { changeMoodChoices } from "../../lib/ipc";
import type { MoodActivity, MoodChange, MoodDiary, MoodGroup } from "../../lib/types";
import { say } from "../../kit/lib/words";
import {
  Button,
  Callout,
  Collapsible,
  Dialog,
  IconButton,
  Input,
  Popover,
  Select,
  VisuallyHidden,
  cn,
} from "../ui";
import { MoodFace } from "./MoodFace";

/** Does a change, and says whether it was done. */
type Do = (change: MoodChange) => Promise<boolean>;

export function MoodChoicesDialog({
  choices,
  onChanged,
  onClose,
}: {
  choices: MoodDiary["choices"];
  onChanged: (diary: MoodDiary) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const run: Do = async (change) => {
    setError(null);
    try {
      onChanged(await changeMoodChoices(change));
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  };
  const groups = choices.groups.filter((g) => !g.hidden);
  const gone = choices.groups.flatMap((g) => g.activities.filter((a) => a.hidden || g.hidden));
  return (
    <Dialog
      open
      chrome="bar"
      title={say("What you can pick")}
      closeLabel={say("Done")}
      onClose={onClose}
      className="max-w-2xl"
    >
      <div className="flex flex-col gap-6">
        {error !== null && (
          <Callout tone="danger" size="sm" role="alert">
            {error}
          </Callout>
        )}
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">{say("The five moods")}</h3>
          <ul className="grid gap-2 sm:grid-cols-5">
            {[5, 4, 3, 2, 1].map((step) => (
              <li key={step} className="flex items-center gap-2 sm:flex-col">
                <MoodFace mood={step} className="size-7" />
                <Name
                  value={choices.words[step - 1]}
                  label={say("The name of mood {n} of 5", { n: step })}
                  onName={(name) => run({ kind: "word", step, name })}
                  className="text-center"
                  mayBeEmpty
                />
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink3">
            {say("Leave a name empty to get PM's own word back.")}
          </p>
        </section>
        {groups.map((group, i) => (
          <GroupEditor
            key={group.id}
            group={group}
            groups={groups}
            first={i === 0}
            last={i === groups.length - 1}
            run={run}
          />
        ))}
        <Add
          label={say("Add a group")}
          placeholder={say("Such as Food or Hobbies")}
          onAdd={(name) => run({ kind: "add_group", name })}
        />
        {gone.length > 0 && (
          <Collapsible title={say("No longer offered ({n})", { n: gone.length })}>
            <p className="mb-2 text-xs text-ink3">
              {say("The days that have one of these still say it. Press one to offer it again.")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {gone.map(({ id, name }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => void run({ kind: "bring_back", id })}
                  className="max-w-full break-words rounded-full border border-dashed border-border2 px-3 py-1 text-sm text-ink3 hover:border-ink4 hover:text-ink"
                >
                  {name}
                </button>
              ))}
            </div>
          </Collapsible>
        )}
      </div>
    </Dialog>
  );
}

/** A name that is kept when the field is left or Enter is pressed. One that is refused goes back. */
function Name({
  value,
  label,
  onName,
  className,
  mayBeEmpty = false,
}: {
  value: string;
  label: string;
  onName: (name: string) => Promise<boolean>;
  className?: string;
  mayBeEmpty?: boolean;
}) {
  const [typed, setTyped] = useState(value);
  const [was, setWas] = useState(value);
  if (was !== value) {
    setWas(value);
    setTyped(value);
  }
  const keep = () => {
    const name = typed.trim();
    if (name === value || (name === "" && !mayBeEmpty)) return setTyped(value);
    void onName(name).then((done) => {
      // PM's own word may be the one that was there.
      if (!done || name === "") setTyped(value);
    });
  };
  return (
    <Input
      aria-label={label}
      value={typed}
      maxLength={60}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={keep}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className={cn("w-full min-w-0", className)}
    />
  );
}

function GroupEditor({
  group,
  groups,
  first,
  last,
  run,
}: {
  group: MoodGroup;
  groups: readonly MoodGroup[];
  first: boolean;
  last: boolean;
  run: Do;
}) {
  const offered = group.activities.filter((a) => !a.hidden);
  return (
    <section aria-label={group.name} className="flex flex-col gap-2 border-t border-border pt-4">
      <div className="flex items-center gap-1.5">
        <Name
          value={group.name}
          label={say("The name of this group")}
          onName={(name) => run({ kind: "rename_group", id: group.id, name })}
          className="font-medium"
        />
        <IconButton
          label={say("Move {name} up", { name: group.name })}
          variant="ghost"
          disabled={first}
          onClick={() => void run({ kind: "move_group", id: group.id, up: true })}
        >
          ↑
        </IconButton>
        <IconButton
          label={say("Move {name} down", { name: group.name })}
          variant="ghost"
          disabled={last}
          onClick={() => void run({ kind: "move_group", id: group.id, up: false })}
        >
          ↓
        </IconButton>
        <Button
          variant="tertiary"
          size="sm"
          onClick={() => void run({ kind: "remove_group", id: group.id })}
        >
          {say("Remove")}
        </Button>
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {offered.map((activity, at) => (
          <li key={activity.id} className="max-w-full">
            <ActivityEditor
              activity={activity}
              group={group}
              groups={groups}
              at={at}
              last={at === offered.length - 1}
              run={run}
            />
          </li>
        ))}
      </ul>
      <Add
        label={say("Add to {name}", { name: group.name })}
        placeholder={say("Something to pick")}
        onAdd={(name) => run({ kind: "add_activity", group: group.id, name })}
      />
    </section>
  );
}

function ActivityEditor({
  activity,
  group,
  groups,
  at,
  last,
  run,
}: {
  activity: MoodActivity;
  group: MoodGroup;
  groups: readonly MoodGroup[];
  at: number;
  last: boolean;
  run: Do;
}) {
  const { id, name } = activity;
  const move = (to: number) => void run({ kind: "move_activity", id, group: group.id, at: to });
  return (
    <Popover
      withinDialog
      escapeClipping
      ariaLabel={say("Change {name}", { name })}
      panelClassName="w-64 max-w-[calc(100vw-1rem)]"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className={cn(
            "max-w-full break-words rounded-full border px-3 py-1 text-sm hover:border-ink4 hover:text-ink",
            open ? "border-ink text-ink" : "border-border2 text-ink2",
          )}
        >
          {name}
        </button>
      )}
    >
      {({ close }) => (
        <div className="flex flex-col gap-3 p-3">
          <Name
            value={name}
            label={say("The name of this activity")}
            onName={(to) => run({ kind: "rename_activity", id, name: to })}
          />
          <label className="flex items-center justify-between gap-2 text-sm text-ink2">
            {say("Group")}
            <Select
              compact
              value={group.id}
              onChange={(e) => {
                close();
                void run({ kind: "move_activity", id, group: e.target.value, at: 1000 });
              }}
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="sm" disabled={at === 0} onClick={() => move(at - 1)}>
              {say("Earlier")}
            </Button>
            <Button variant="secondary" size="sm" disabled={last} onClick={() => move(at + 1)}>
              {say("Later")}
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              className="ml-auto"
              onClick={() => {
                close();
                void run({ kind: "remove_activity", id });
              }}
            >
              {say("Remove")}
            </Button>
          </div>
        </div>
      )}
    </Popover>
  );
}

function Add({
  label,
  placeholder,
  onAdd,
}: {
  label: string;
  placeholder: string;
  onAdd: (name: string) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === "") return;
    void onAdd(name).then((done) => done && setName(""));
  };
  return (
    <form onSubmit={add} className="flex max-w-sm items-center gap-1.5">
      <Input
        aria-label={label}
        value={name}
        maxLength={60}
        placeholder={placeholder}
        onChange={(e) => setName(e.target.value)}
        className="min-w-0 flex-1"
      />
      <Button type="submit" variant="secondary" size="sm" disabled={name.trim() === ""}>
        {say("Add")}
        <VisuallyHidden>{label}</VisuallyHidden>
      </Button>
    </form>
  );
}
