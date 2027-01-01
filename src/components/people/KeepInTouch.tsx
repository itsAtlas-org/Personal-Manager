// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Keep in touch" (#1689): how often, for one person (beside "Last met" on their record) or for
// everyone ticked. A menu of usual periods, and "Something else…" for a number and a unit of one's own.

import { useId, useRef, useState } from "react";
import {
  everyWords,
  lastTouchLine,
  nextTouchLine,
  touchEvery,
  touchParts,
  TOUCH_CHOICES,
  TOUCH_MOST,
  TOUCH_UNITS,
  type TouchUnit,
} from "../../lib/inTouch";
import type { InTouch, TouchEvery } from "../../lib/types";
import { Button, Dialog, Input, Select } from "../ui";
import { say, sayAs } from "../../kit/lib/words";

const OWN = "own";
const NEVER = "never";

/** The menu's choices, with `has` among them when it is one of the user's own. */
function Choices({ has }: { has?: TouchEvery }) {
  const choices = has && !TOUCH_CHOICES.includes(has) ? [has, ...TOUCH_CHOICES] : TOUCH_CHOICES;
  return (
    <>
      {choices.map((every) => (
        <option key={every} value={every}>
          {everyWords(every)}
        </option>
      ))}
      <option value={OWN}>{say("Something else…")}</option>
    </>
  );
}

interface Props {
  /** What is set now. */
  touch: InTouch | null;
  today: Date;
  onChoose: (every: TouchEvery | null) => void;
}

export function KeepInTouch({ touch, today, onChoose }: Props) {
  const id = useId();
  const [own, setOwn] = useState(false);
  return (
    <div
      data-help="people-in-touch"
      className="flex flex-wrap items-center gap-2 text-sm text-ink2"
    >
      <label htmlFor={id}>{say("Keep in touch")}</label>
      <Select
        id={id}
        compact
        value={touch?.every ?? NEVER}
        onChange={(e) => {
          if (e.target.value === OWN) setOwn(true);
          else onChoose(e.target.value === NEVER ? null : e.target.value);
        }}
      >
        <option value={NEVER}>{say("no reminder")}</option>
        <Choices has={touch?.every} />
      </Select>
      {touch && <span className="text-xs text-ink3">{nextTouchLine(touch, today)}</span>}
      {/* The timeline says when they last met, called or wrote. A mail may not stand in it. */}
      {touch?.mail && <span className="text-xs text-ink3">{lastTouchLine(touch, today)}</span>}
      {own && <OwnPeriod has={touch?.every} onChoose={onChoose} onClose={() => setOwn(false)} />}
    </div>
  );
}

/** The same for everyone ticked, in the selection bar. It doesn't say what they have now. */
export function KeepInTouchOfMany({ onChoose }: Pick<Props, "onChoose">) {
  const [own, setOwn] = useState(false);
  return (
    <>
      <Select
        compact
        data-help="people-in-touch"
        aria-label={say("Keep in touch")}
        value=""
        onChange={(e) => {
          if (e.target.value === OWN) setOwn(true);
          else if (e.target.value !== "")
            onChoose(e.target.value === NEVER ? null : e.target.value);
        }}
      >
        <option value="">{say("Keep in touch")}</option>
        <option value={NEVER}>{say("no reminder")}</option>
        <Choices />
      </Select>
      {own && <OwnPeriod onChoose={onChoose} onClose={() => setOwn(false)} />}
    </>
  );
}

function OwnPeriod({
  has,
  onChoose,
  onClose,
}: {
  has?: TouchEvery;
  onChoose: Props["onChoose"];
  onClose: () => void;
}) {
  const id = useId();
  const now = has ? touchParts(has) : null;
  const [typed, setTyped] = useState(now ? String(now.n) : "");
  const [unit, setUnit] = useState<TouchUnit>(now?.unit ?? "W");
  const [wrong, setWrong] = useState(false);
  const box = useRef<HTMLInputElement>(null);

  function submit() {
    const every = touchEvery(typed, unit);
    if (!every) {
      setWrong(true);
      box.current?.focus();
      return;
    }
    onChoose(every);
    onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Keep in touch")}
      helpId="people-in-touch"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" onClick={submit}>
            {say("Save")}
          </Button>
        </>
      }
    >
      <form
        className="mt-4 flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
          <label htmlFor={id}>{sayAs("how often: every 10 days", "Every")}</label>
          <span className="w-20">
            <Input
              ref={box}
              id={id}
              inputMode="numeric"
              data-autofocus
              value={typed}
              aria-invalid={wrong || undefined}
              aria-describedby={wrong ? `${id}-wrong` : undefined}
              onChange={(e) => {
                setTyped(e.target.value);
                setWrong(false);
              }}
            />
          </span>
          <Select
            aria-label={say("Days, weeks, months or years")}
            value={unit}
            onChange={(e) => setUnit(e.target.value as TouchUnit)}
          >
            {TOUCH_UNITS.map((u) => (
              <option key={u.unit} value={u.unit}>
                {u.label}
              </option>
            ))}
          </Select>
        </div>
        {wrong && (
          <p id={`${id}-wrong`} role="alert" className="text-xs text-st-due">
            {say("Give a whole number from 1 to {most}.", { most: TOUCH_MOST })}
          </p>
        )}
      </form>
    </Dialog>
  );
}
