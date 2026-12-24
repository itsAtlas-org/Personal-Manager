// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An address or "where they are now" box with Find beside it. Find sends the box's text to the
// address search (`usePlaceFind`) and opens a dropdown of matches under the box; picking one hands the
// match to the row, which fills the address from it. The box is plain text first and always: until the
// search's state is read, when it is off in Settings, and when it can't be reached, there is no Find
// and typing works as it always did.
//
// Keys, in the field: ArrowDown and ArrowUp move through the matches, Enter picks the highlighted one
// (else presses Find, when Find is shown; Shift+Enter is a new line in an address), and Escape closes
// the dropdown, leaving the text as typed, and is the dialog's only when nothing is showing.

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { PlaceMatch } from "../../lib/types";
import { Button, Input, Textarea } from "../ui";
import { FindPanel } from "./FindPanel";
import { listId, optionId, usePlaceFind } from "./usePlaceFind";

interface Props {
  /** What the row is called to a screen reader: "Address 1". */
  name: string;
  /** An address is several lines; a place is one. */
  multiline: boolean;
  value: string;
  placeholder: string;
  onText: (text: string) => void;
  /** A match was chosen: the row fills itself from it. */
  onPick: (match: PlaceMatch) => void;
  /** Said under the box (a problem with the text). */
  error?: ReactNode;
}

export function PlaceField({ name, multiline, value, placeholder, onText, onPick, error }: Props) {
  const find = usePlaceFind(value, onPick);
  const id = useId();
  const fieldRef = useRef<HTMLTextAreaElement | HTMLInputElement>(null);
  const showing = find.phase === "list";

  function onKeyDown(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    // An input method's keys are its own (WebKit sends the Enter that ends a composition after it,
    // as key code 229).
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!showing) return;
      e.preventDefault();
      find.move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      if (showing && find.active >= 0) {
        e.preventDefault();
        find.pickActive();
      } else if (find.shown && !(multiline && e.shiftKey)) {
        // Enter presses Find only where Find is shown; otherwise it is the field's own.
        e.preventDefault();
        find.press();
      }
    } else if (e.key === "Escape" && find.phase !== "idle") {
      // The dropdown's own: closing it never closes the editor behind it.
      e.stopPropagation();
      find.close();
    }
  }

  const combo = find.shown
    ? ({
        role: "combobox",
        "aria-autocomplete": "list",
        "aria-haspopup": "listbox",
        "aria-expanded": showing,
        "aria-controls": listId(id),
        "aria-activedescendant":
          showing && find.active >= 0 ? optionId(id, find.active) : undefined,
      } as const)
    : {};
  // Enter looks the address up, so a new line needs saying how to make: where Find is shown only.
  const hintId = `${id}-keys`;
  const hint = find.shown && multiline;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {multiline ? (
            <Textarea
              ref={fieldRef as React.Ref<HTMLTextAreaElement>}
              rows={3}
              aria-label={name}
              placeholder={placeholder}
              value={value}
              onChange={(e) => onText(e.target.value)}
              onKeyDown={onKeyDown}
              onBlur={find.phase === "list" ? find.close : undefined}
              aria-describedby={hint ? hintId : undefined}
              {...combo}
            />
          ) : (
            <Input
              ref={fieldRef as React.Ref<HTMLInputElement>}
              aria-label={name}
              placeholder={placeholder}
              value={value}
              onChange={(e) => onText(e.target.value)}
              onKeyDown={onKeyDown}
              onBlur={find.phase === "list" ? find.close : undefined}
              {...combo}
            />
          )}
        </div>
        {find.shown && (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Find ${name}`}
            disabled={value.trim() === "" || find.phase === "busy"}
            onClick={() => {
              // The matches are picked with the field's keys, and this button is disabled meanwhile.
              fieldRef.current?.focus();
              find.press();
            }}
          >
            Find
          </Button>
        )}
      </div>
      {hint && (
        <p id={hintId} className="text-xs text-ink4">
          Enter looks it up; Shift+Enter starts a new line.
        </p>
      )}
      {error}
      <FindPanel find={find} id={id} label={`${name} search`} fieldRef={fieldRef} />
    </div>
  );
}
