// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which project the event in the details pop-up belongs to (#1333): the user's own link, PM's guess
// from the title, and the choice that changes either. Kept in PM, never written to the calendar, so
// it's here for every synced event, read-only and iCloud ones too, with editing on or off.
//
// Mount it keyed by the event's row id: the pop-up can be re-pointed at another event, and nothing
// of one event's answer or half-made choice may show on the next.

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type {
  CalendarEvent,
  EventProject as EventProjectState,
  EventProjectReach,
} from "../../../lib/types";
import { eventProject, onEventProjectsChanged, setEventProject } from "../../../lib/ipc";
import { subscribeUntilCleanup } from "../../../lib/subscribe";
import { Button, RadioChoice, Select } from "../../ui";
import { Field } from "./PopoverField";

interface Props {
  event: CalendarEvent;
  /** The pop-up is placed and showing, so focus can go into it. */
  placed: boolean;
  /** Set when the pop-up was opened to choose (the right-click menu's "Project…"): the choice opens
   *  with focus in it. A new value is a new asking. */
  pick: DOMRect | null;
  /** The project there is to open: the one the event is linked to, else its milestone's, as it's
   *  read and as it changes. */
  onProject: (project: string | null) => void;
}

export function EventProject({ event, placed, pick, onProject }: Props) {
  const [state, setState] = useState<EventProjectState | null>(null);
  const [choosing, setChoosing] = useState(false);
  // What the open choice has been changed to; null until then, so it starts on what's true.
  const [draft, setDraft] = useState<string | null>(null);
  const [draftReach, setDraftReach] = useState<EventProjectReach | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failed, setFailed] = useState("");
  // Which read or save is the newest: an older answer arriving late changes nothing.
  const latest = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  // The button that opens the choice, whichever of the three is showing.
  const openerRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"select" | "opener" | null>(null);
  const alive = useRef(true);
  const id = useId();

  useEffect(() => {
    alive.current = true;
    const read = () => {
      const asked = ++latest.current;
      eventProject(event.id)
        .then((got) => {
          if (alive.current && asked === latest.current) setState(got);
        })
        // The row has gone, or the store is closed: the line stays as it is.
        .catch(() => {});
    };
    read();
    const off = subscribeUntilCleanup(() => onEventProjectsChanged(read));
    return () => {
      alive.current = false;
      off();
    };
  }, [event.id]);

  useEffect(() => {
    if (state) onProject(state.project ?? state.milestone?.project_name ?? null);
  }, [state, onProject]);

  const open = useCallback(() => {
    setDraft(null);
    setDraftReach(null);
    setFailed("");
    setChoosing(true);
    focusNext.current = "select";
  }, []);

  useEffect(() => {
    if (pick) open();
  }, [pick, open]);

  // Focus follows the line as it changes, once what it goes to is on screen.
  useEffect(() => {
    if (!placed || focusNext.current === null) return;
    const el = focusNext.current === "select" ? selectRef.current : openerRef.current;
    if (!el) return;
    focusNext.current = null;
    el.focus();
  });

  function cancel() {
    if (busyRef.current) return;
    focusNext.current = "opener";
    setFailed("");
    setChoosing(false);
  }

  async function save(project: string | null, reach: EventProjectReach) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed("");
    try {
      const now = await setEventProject(event.id, project, reach);
      if (!alive.current) return;
      latest.current += 1;
      // The button pressed is about to go: focus moves on, unless the user has moved it themselves.
      const at = document.activeElement;
      if (!at || at === document.body || rootRef.current?.contains(at)) {
        focusNext.current = "opener";
      }
      setChoosing(false);
      setState(now);
    } catch (e) {
      if (alive.current) setFailed(String(e));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  // Nothing until PM has answered.
  if (!state) return null;
  const milestone = state.milestone;
  const milestoneLine = milestone && (
    <div>
      <span className="text-ink">{milestone.project_name}</span>
      {milestone.label ? <span className="text-ink4"> · {milestone.label}</span> : null}
    </div>
  );

  const value =
    draft !== null && (draft === "" || state.projects.includes(draft))
      ? draft
      : (state.project ?? "");
  const reach = draftReach ?? (state.only_this ? "only_this" : "every");

  /** Escape closes the choice and stops there, so the pop-up stays open. */
  function onChoiceKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Escape" || busyRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    cancel();
  }

  const openerButton = (words: string, name?: string, describedBy?: string) => (
    <Button
      ref={openerRef}
      variant="tertiary"
      size="sm"
      aria-label={name}
      aria-describedby={describedBy}
      onClick={open}
    >
      {words}
    </Button>
  );

  // What a link, or the user's "No project", covers on a repeating event.
  const covers = state.repeats && (
    <p className="text-ink4">{state.only_this ? "Only this one" : "The whole series"}</p>
  );

  let line: ReactNode;
  if (!state.linkable) {
    line = (
      <p className="text-ink3">
        This event can&apos;t be linked, because its calendar gives it no permanent ID.
      </p>
    );
  } else if (choosing) {
    line = (
      <div className="flex w-full flex-col gap-2" onKeyDown={onChoiceKey}>
        <Select
          ref={selectRef}
          aria-label="Project"
          value={value}
          onChange={(e) => setDraft(e.target.value)}
          className="w-full min-w-0"
          compact
        >
          <option value="">No project</option>
          {state.projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        {state.repeats && (
          <fieldset aria-label="Which occurrences" className="min-w-0">
            <RadioChoice
              name={`${id}-reach`}
              value="every"
              current={reach}
              onSelect={setDraftReach}
              label="Every time it repeats"
              detail="All of them, apart from any you've set one at a time."
              disabled={false}
              busy={busy}
            />
            <RadioChoice
              name={`${id}-reach`}
              value="only_this"
              current={reach}
              onSelect={setDraftReach}
              label="Only this one"
              detail="The others keep the project they have."
              disabled={false}
              busy={busy}
            />
          </fieldset>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            aria-disabled={busy || undefined}
            onClick={() => void save(value || null, reach)}
          >
            Save
          </Button>
          <Button variant="tertiary" size="sm" aria-disabled={busy || undefined} onClick={cancel}>
            Cancel
          </Button>
        </div>
        <p className="text-ink4">Only PM keeps this. Nothing changes in your calendar.</p>
      </div>
    );
  } else if (state.project) {
    line = (
      <>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2">
          <span
            id={`${id}-name`}
            className="min-w-0 font-semibold text-ink [overflow-wrap:anywhere]"
          >
            {state.project}
          </span>
          {openerButton("Change", "Change project", `${id}-name`)}
        </div>
        {covers}
        {milestone && (
          <p className="text-ink4 [overflow-wrap:anywhere]">
            Also a milestone: {milestone.label ? `${milestone.label} · ` : ""}
            {milestone.project_name}
          </p>
        )}
      </>
    );
  } else if (state.suggestion) {
    const suggestion = state.suggestion;
    line = (
      <>
        <p id={`${id}-ask`} className="[overflow-wrap:anywhere]">
          Is this for {suggestion}?
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            aria-disabled={busy || undefined}
            aria-describedby={`${id}-ask`}
            onClick={() => void save(suggestion, "every")}
          >
            Yes, link it
          </Button>
          <Button
            variant="tertiary"
            size="sm"
            aria-disabled={busy || undefined}
            aria-describedby={`${id}-ask`}
            onClick={() => void save(null, "every")}
          >
            Not this project
          </Button>
          {openerButton("Choose another", undefined, `${id}-ask`)}
        </div>
      </>
    );
  } else {
    line = (
      <>
        {milestoneLine || (
          <>
            <p>None</p>
            {state.dismissed && covers}
          </>
        )}
        {openerButton("Choose a project")}
      </>
    );
  }

  return (
    <Field label="Project">
      <div ref={rootRef} role="group" aria-label="Project">
        <div className="flex flex-col items-start gap-1">{line}</div>
        {/* Always there (empty, it takes no room), so a screen reader hears it. */}
        <p role="status" className="text-st-due [overflow-wrap:anywhere]">
          {failed}
        </p>
      </div>
    </Field>
  );
}
