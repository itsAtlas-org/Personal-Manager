// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What "Go through all settings" adds around the pages: the start, where the person ticks the pages they
// want; the list of them in place of the rail; the bar with Previous, Skip and Next; and the end. The settings
// between are the pages' own, so nothing here writes one.

import { useState } from "react";
import { Button, NavItem, Progress } from "../ui";
import { SETTINGS_TABS, type SettingsFeatures, type SettingsTab } from "./registry";
import { pagesNow, walkGroups, type Walk } from "./walk";

const tabOf = (id: SettingsTab) => SETTINGS_TABS.find((t) => t.id === id)!;

export function WalkStart({
  features,
  stopped,
  onStart,
  onGoOn,
  onCancel,
}: {
  features: SettingsFeatures;
  /** A walk that was stopped on the way. */
  stopped: Walk | null;
  onStart: (pages: SettingsTab[]) => void;
  onGoOn: (walk: Walk) => void;
  onCancel: () => void;
}) {
  const groups = walkGroups(features);
  const all = groups.flatMap((g) => g.tabs);
  const [without, setWithout] = useState<ReadonlySet<SettingsTab>>(
    () => new Set(SETTINGS_TABS.filter((t) => t.walk === false).map((t) => t.id)),
  );
  const pages = all.filter((t) => !without.has(t.id)).map((t) => t.id);
  const goOn = stopped && pagesNow(stopped, features).length > 0 ? stopped : null;
  return (
    <div className="mx-auto max-w-3xl px-6 pb-10 pt-8" data-help="settings-walk">
      <h2 className="pm-h1 font-head text-ink">Go through all settings</h2>
      <p className="mt-2 text-sm text-ink3">
        One thing at a time. Nothing changes unless you change it, and you can stop whenever you
        like.
      </p>
      {goOn && (
        <div className="walk-goon">
          <p className="min-w-0 flex-1 text-sm text-ink2">
            You stopped at {tabOf(goOn.page).label} last time.
          </p>
          <Button variant="primary" onClick={() => onGoOn(goOn)}>
            Go on from there
          </Button>
        </div>
      )}
      <div className="mt-5 grid gap-5 min-[52rem]:grid-cols-2">
        {groups.map((g) => (
          <fieldset key={g.header}>
            <legend className="text-xs font-semibold text-ink3">{g.header}</legend>
            <ul className="mt-1 flex flex-col">
              {g.tabs.map((t) => (
                <li key={t.id}>
                  <label className="flex items-start gap-3 rounded-[var(--radius-sm)] py-1.5">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!without.has(t.id)}
                      aria-label={t.label}
                      aria-describedby={`walk-${t.id}`}
                      onChange={(e) => {
                        const next = new Set(without);
                        if (e.currentTarget.checked) next.delete(t.id);
                        else next.add(t.id);
                        setWithout(next);
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm text-ink">{t.label}</span>
                      <span id={`walk-${t.id}`} className="block text-xs text-ink3">
                        {t.hint}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        ))}
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button
          variant={goOn ? "secondary" : "primary"}
          size="lg"
          disabled={pages.length === 0}
          onClick={() => onStart(pages)}
        >
          {goOn ? "Start from the beginning" : "Start"}
        </Button>
        <Button variant="tertiary" onClick={onCancel}>
          Not now
        </Button>
      </div>
    </div>
  );
}

/** In place of the rail: the pages of this walk, those behind it ticked, and the sections of the open one. */
export function WalkPages({
  walk,
  features,
  stops,
  open,
  onPage,
  onSection,
}: {
  walk: Walk;
  features: SettingsFeatures;
  /** The open page's sections. */
  stops: readonly { id: string; label: string }[];
  open: string | null;
  onPage: (page: SettingsTab) => void;
  onSection: (id: string) => void;
}) {
  const pages = pagesNow(walk, features);
  const at = pages.indexOf(walk.page);
  return (
    <nav aria-label="Pages to go through" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <ol className="flex flex-col gap-0.5">
        {pages.map((id, i) => {
          const { label, Icon } = tabOf(id);
          return (
            <li key={id}>
              <NavItem
                active={i === at}
                onClick={() => onPage(id)}
                leading={<Icon className="h-4 w-4" />}
                trailing={
                  i < at ? (
                    <span className="text-xs text-ink3">
                      <span aria-hidden>✓</span>
                      <span className="sr-only">Seen</span>
                    </span>
                  ) : undefined
                }
              >
                {label}
              </NavItem>
              {i === at && stops.length > 1 && (
                <ol className="walk-stops">
                  {stops.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        aria-current={s.id === open ? "step" : undefined}
                        onClick={() => onSection(s.id)}
                      >
                        {s.label}
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Under the page: how far it is, and the way on. */
export function WalkBar({
  walk,
  features,
  stops,
  open,
  returnTo,
  waiting,
  onBack,
  onSkip,
  onNext,
  onReturn,
}: {
  walk: Walk;
  features: SettingsFeatures;
  stops: readonly { id: string; label: string }[];
  open: string | null;
  /** Set when the page on screen isn't one of the walk (a link led there, or its own was switched off): the
   *  one to go on with. */
  returnTo: SettingsTab | null;
  /** The page is still being drawn. */
  waiting: boolean;
  onBack: () => void;
  onSkip: () => void;
  onNext: () => void;
  onReturn: (page: SettingsTab) => void;
}) {
  const pages = pagesNow(walk, features);
  const page = Math.max(0, pages.indexOf(walk.page));
  const stop = Math.max(
    0,
    stops.findIndex((s) => s.id === open),
  );
  const lastPage = page === pages.length - 1;
  const last = lastPage && stop >= stops.length - 1;
  const label = tabOf(walk.page).label;
  if (returnTo)
    return (
      <div className="walk-bar">
        <p className="min-w-0 flex-1 text-sm text-ink3">
          This page isn&rsquo;t the one you were going through.
        </p>
        <Button variant="primary" onClick={() => onReturn(returnTo)}>
          Go on with {tabOf(returnTo).label}
        </Button>
      </div>
    );
  const words = `${label}, page ${page + 1} of ${pages.length}`;
  return (
    <div role="group" aria-label="Go through all settings">
      <Progress
        label="How far you are"
        value={(page + (stops.length > 0 ? stop / stops.length : 0)) / pages.length}
        valueText={words}
      />
      <div className="walk-bar">
        <Button variant="tertiary" onClick={onBack}>
          Previous
        </Button>
        <p role="status" className="min-w-0 flex-1 truncate text-sm text-ink3">
          <span className="text-ink2">{label}</span>
          {stops.length > 1 && `: ${stops[stop].label}, ${stop + 1} of ${stops.length}`}
        </p>
        {!lastPage && stops.length > 1 && (
          <Button variant="tertiary" onClick={onSkip}>
            Skip this page
          </Button>
        )}
        <Button variant="primary" onClick={onNext} disabled={waiting}>
          {last ? "Finish" : "Next"}
        </Button>
      </div>
    </div>
  );
}

export function WalkEnd({ onClose, onSettings }: { onClose: () => void; onSettings: () => void }) {
  return (
    <div className="mx-auto max-w-3xl px-6 pb-10 pt-8">
      <h2 className="pm-h1 font-head text-ink">That&rsquo;s all of them</h2>
      <p className="mt-2 text-sm text-ink3">
        Everything is saved already. You can go through them again under General, Run setup again.
      </p>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" onClick={onClose}>
          Back to PM
        </Button>
        <Button variant="tertiary" onClick={onSettings}>
          Stay in Settings
        </Button>
      </div>
    </div>
  );
}
