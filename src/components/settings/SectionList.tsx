// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sections of a Settings page, as a list to pick from: the one picked is open beside it, or in its
// place in a narrow window (settings.css decides which, by the room there is).

import { useLayoutEffect, useMemo, useState } from "react";
import { RESET_SECTION, sectionsFor, type SettingsSectionDef, type SettingsTab } from "./registry";
import { AttentionDot } from "../AttentionDot";
import { sectionIcon } from "./sectionIcons";
import { say } from "../../kit/lib/words";

/** Which of a page's sections are there now, in order. Some come and go with what is set up (a developer's
 *  tools, what a slow read brings), and one that isn't drawn can't be opened. */
export function useSectionsHere(
  /** The page's element, once it is drawn. */
  page: HTMLElement | null,
  tab: SettingsTab,
): readonly SettingsSectionDef[] {
  const [here, setHere] = useState<{ tab: SettingsTab; ids: string }>({ tab, ids: "" });
  useLayoutEffect(() => {
    if (!page) return;
    const read = () => {
      const ids = [...page.querySelectorAll("[data-settings-section]")]
        .map((el) => el.id)
        .join(" ");
      setHere((was) => (was.tab === tab && was.ids === ids ? was : { tab, ids }));
    };
    read();
    const seen = new MutationObserver(read);
    seen.observe(page, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, [page, tab]);
  return useMemo(() => {
    const drawn = new Set(here.tab === tab ? here.ids.split(" ") : []);
    return [...sectionsFor(tab), RESET_SECTION].filter((s) => drawn.has(s.id));
  }, [here, tab]);
}

export function SectionList({
  title,
  sections,
  open,
  onPick,
  marked,
}: {
  title: string;
  sections: readonly SettingsSectionDef[];
  /** The section that is open. */
  open: string | null;
  onPick: (id: string) => void;
  /** The section a better-fitting local model waits in: the dot of the page goes on there. */
  marked?: string;
}) {
  return (
    <nav aria-label={say("{title}: sections", { title })}>
      <ul className="flex flex-col gap-1.5">
        {sections.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              data-section={s.id}
              aria-current={open === s.id ? "true" : undefined}
              onClick={() => onPick(s.id)}
              className="pm-set-item"
            >
              <span aria-hidden className="pm-set-tile">
                <svg viewBox="0 0 24 24" className="h-5 w-5">
                  <path
                    d={sectionIcon(s.id)}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink">{s.label}</span>
                <span className="block text-xs text-ink3">{s.hint}</span>
              </span>
              {marked === s.id && (
                <AttentionDot label={say("A better-fitting local model is available")} />
              )}
              <span aria-hidden className="pm-set-go">
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
