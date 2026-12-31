// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The small pieces around the People list: the filter rail on its left (with the label controls: a
// button to add a label, each label under its parent with a fold and a menu, and dragging one label onto
// another), the upcoming-birthdays strip at the top of the All list, and the right pane's empty state.
// The record that fills the pane is `PersonRecord`.

import { useRef, type MouseEvent } from "react";
import { openContextMenu, openMenuFromKeyboard, wantsAppMenu } from "../../lib/contextMenu";
import { labelMenuItems } from "../../lib/labelMenu";
import { labelRows, labelsAbove, labelsToGoUnder, PEOPLE_LISTS } from "../../lib/peopleLabels";
import { relationFilterName, relationFilters, sameRelation } from "../../lib/relations";
import type { PeopleFilter, PersonLabel, PersonRow } from "../../lib/types";
import type { UpcomingBirthday } from "../../lib/people";
import { Button, cn, VisuallyHidden } from "../ui";
import { LabelItem } from "./LabelItem";
import { DROP_ON_NOTHING, DROP_ON_TOP, useLabelDrag } from "./useLabelDrag";
import type { LabelFolds } from "./useLabelFolds";
import { say, sayCount } from "../../kit/lib/words";

/** What the rail asks the tab to do with a label. */
export interface LabelActions {
  newSublabel: (parent: PersonLabel) => void;
  rename: (label: PersonLabel) => void;
  /** Ask which label to put it under. */
  putUnder: (label: PersonLabel) => void;
  /** It was dropped on another label, or (`null`) at the top level. `ask`: so close to where it was picked
   *  up that it may have been a click. */
  drop: (label: PersonLabel, parentId: number | null, ask: boolean) => void;
  setInherit: (label: PersonLabel, on: boolean) => void;
  askDelete: (label: PersonLabel) => void;
}

interface RailProps {
  filter: PeopleFilter;
  labels: readonly PersonLabel[];
  /** Each person's relations to you, for the filters under the labels. */
  relations: readonly (readonly string[])[];
  folds: LabelFolds;
  actions: LabelActions;
  onChange: (filter: PeopleFilter) => void;
  onNewLabel: () => void;
}

export function FilterRail({
  filter,
  labels,
  relations,
  folds,
  actions,
  onChange,
  onNewLabel,
}: RailProps) {
  const navRef = useRef<HTMLElement>(null);
  const drag = useLabelDrag(navRef, labels, {
    onDrop: actions.drop,
    onPick: (label) => onChange({ Label: label.id }),
  });
  const shown = typeof filter === "object" && "Label" in filter ? filter.Label : null;
  const related = typeof filter === "object" && "Relations" in filter ? filter.Relations : null;
  const showing = (values: readonly string[]) =>
    related !== null &&
    related.length === values.length &&
    values.every((v, i) => sameRelation(v, related[i]));
  // The one being shown stays in the list after its last person goes.
  const toYou = relationFilters(relations);
  if (related && !toYou.some((f) => showing(f.values))) {
    toYou.push({ name: relationFilterName(related), values: related, count: 0, inGroup: false });
  }
  const nested = labels.some((l) => l.parent_id !== null);

  function openMenu(e: Parameters<typeof openContextMenu>[0], label: PersonLabel) {
    // The menu, and any dialog it opens, gives focus back to what had it: something in this label's row,
    // which a click or a right-click alone doesn't see to.
    const row = navRef.current?.querySelector<HTMLElement>(`[data-label-drop="${label.id}"]`);
    if (!row?.contains(document.activeElement)) {
      row?.querySelector<HTMLElement>("[data-label-more]")?.focus();
    }
    openContextMenu(
      e,
      say("Label {name}", { name: label.name }),
      labelMenuItems(
        {
          inherit: label.inherit,
          canMove: label.parent_id !== null || labelsToGoUnder(labels, label.id).length > 0,
        },
        {
          newSublabel: () => actions.newSublabel(label),
          rename: () => actions.rename(label),
          putUnder: () => actions.putUnder(label),
          setInherit: (on) => actions.setInherit(label, on),
          askDelete: () => actions.askDelete(label),
        },
      ),
    );
  }

  function menuFromButton(e: MouseEvent, label: PersonLabel) {
    const button = e.currentTarget as HTMLElement;
    // A click doesn't focus a button in WebKit, and it is where focus comes back to.
    button.focus();
    // Pressed from the keyboard (a click with no presses counted): the same as the Menu key on it, which
    // starts on the menu's first item.
    if (e.detail === 0 && openMenuFromKeyboard(button)) return;
    const at = button.getBoundingClientRect();
    openMenu({ clientX: at.left, clientY: at.bottom, preventDefault: () => {} }, label);
  }

  function onContextMenu(e: MouseEvent) {
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-label-drop]");
    const label = labels.find((l) => l.id === Number(row?.dataset.labelDrop));
    if (label && wantsAppMenu(e)) openMenu(e, label);
  }

  const item = (name: keyof typeof PEOPLE_LISTS) => {
    const on = filter === name;
    const top = name === "All";
    return (
      <li
        key={name}
        data-label-drop={top ? DROP_ON_TOP : DROP_ON_NOTHING}
        className={cn(
          "flex rounded-[var(--radius-sm)]",
          top && drag.over?.parentId === null && "ring-2 ring-accent-text",
        )}
      >
        <button
          type="button"
          aria-current={on ? "true" : undefined}
          onClick={() => onChange(name)}
          className={cn(
            "pm-filter min-w-0 flex-1 truncate rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-sm",
            on ? "bg-accent-soft text-ink" : "text-ink2 hover:bg-surface",
          )}
        >
          {PEOPLE_LISTS[name]}
        </button>
      </li>
    );
  };
  return (
    // It fills its column, so the empty part under the labels is somewhere to drop one. The room on its
    // right is the floating scrollbar's: WebKitGTK lays one over the column's last 20 px or so, unseen,
    // and it took the presses meant for the ⋯ buttons under it (the calendar's `FLOAT_BAR_PX`).
    <nav
      ref={navRef}
      aria-label={say("People filters")}
      data-help="people-list"
      className={cn(
        "flex shrink-0 grow flex-col gap-2 py-2 pl-2 pr-[24px]",
        drag.dragging !== null && "cursor-grabbing select-none [&_*]:cursor-grabbing",
      )}
      onPointerDown={drag.onPointerDown}
      onContextMenu={onContextMenu}
    >
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {item("All")}
        {item("Starred")}
        {labelRows(labels, folds.closed, shown).map((row) => (
          <LabelItem
            key={row.label.id}
            row={row}
            on={shown === row.label.id}
            nested={nested}
            lifted={drag.dragging === row.label.id}
            target={drag.over?.parentId === row.label.id}
            onPick={() => onChange({ Label: row.label.id })}
            // One drawn only because it leads to the label being shown is folded by those it is under, so
            // opening it opens them.
            onFold={(open) =>
              folds.set(
                open ? [row.label, ...labelsAbove(labels, row.label.id)] : [row.label],
                open,
              )
            }
            onMenu={(e) => menuFromButton(e, row.label)}
          />
        ))}
        {item("Unlabelled")}
        {item("Trash")}
      </ul>
      <Button
        variant="tertiary"
        size="xs"
        data-label-add
        data-help="people-labels"
        className="self-start"
        onClick={onNewLabel}
      >
        {say("Add a label")}
      </Button>
      {toYou.length > 0 && (
        <div className="mt-2 flex flex-col gap-0.5">
          <h2 className="px-2 text-xs font-semibold text-ink3">{say("Relation to you")}</h2>
          <ul
            aria-label={say("Relation to you")}
            className="m-0 flex list-none flex-col gap-0.5 p-0"
          >
            {toYou.map((f) => (
              <li key={`${f.inGroup}|${f.name}`}>
                <button
                  type="button"
                  aria-current={showing(f.values) ? "true" : undefined}
                  onClick={() => onChange({ Relations: f.values })}
                  className={cn(
                    "pm-filter flex w-full items-baseline gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-sm",
                    f.inGroup && "pl-5",
                    showing(f.values) ? "bg-accent-soft text-ink" : "text-ink2 hover:bg-surface",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="text-xs text-ink3">{f.count}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <VisuallyHidden aria-live="polite">{drag.said}</VisuallyHidden>
    </nav>
  );
}

interface StripProps {
  birthdays: readonly UpcomingBirthday[];
  onOpen: (row: PersonRow) => void;
}

/** The next 30 days' birthdays; nothing at all when there are none. */
export function BirthdayStrip({ birthdays, onOpen }: StripProps) {
  if (birthdays.length === 0) return null;
  return (
    <section
      aria-label={say("Upcoming birthdays")}
      data-help="people-list"
      className="border-b border-border px-4 py-2"
    >
      <h2 className="text-xs font-semibold text-ink3">{say("Coming up")}</h2>
      <ul className="m-0 mt-1 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
        {birthdays.map((b) => (
          <li key={b.row.id}>
            <button
              type="button"
              onClick={() => onOpen(b.row)}
              className="text-left text-sm text-ink2 hover:text-ink"
            >
              <span className="font-semibold text-ink">{b.row.display_name}</span>
              <span className="text-ink3">
                {b.inDays === 0
                  ? ` ${say("· {text} (today)", { text: b.text })}`
                  : ` ${sayCount(b.inDays, "· {text} (tomorrow)", "· {text}", { text: b.text })}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The right pane with nobody open. */
export function NoPersonPane() {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <p className="max-w-xs text-sm text-ink3">
        {say("Nobody selected. Pick someone from the list.")}
      </p>
    </div>
  );
}
