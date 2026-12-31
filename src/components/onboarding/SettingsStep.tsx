// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A screen of setup made of Settings' sections (setupScreens.ts says which). The pages are Settings' own,
// with everything but the screen's sections hidden, so a control works here as it does there: it saves as
// it changes. setup.css lays them out.

import { useLayoutEffect, useMemo, useState } from "react";

import { IndexingSpeedControl } from "../ConnectorsSettings";
import { type SettingsFeatures, type SettingsTab } from "../settings/registry";
import { sectionIconStyles } from "../settings/sectionIcons";
import { SettingsPage } from "../settings/SettingsPage";
import { useIndexingSpeed } from "../settings/useIndexingSpeed";
import { sectionsAt, type Level, type Screen } from "./setupScreens";
import { say } from "../../kit/lib/words";

/** How long a page may take to read what it shows before the screen says there is nothing. */
const PATIENCE_MS = 1200;

export function SettingsStep({
  screen,
  level,
  features,
  onTab,
  onSection,
  onError,
}: {
  screen: Screen;
  level: Level;
  features: SettingsFeatures;
  /** A link in a section to another page of Settings. */
  onTab: (tab: SettingsTab) => void;
  /** A link in a section to another section of its page. */
  onSection: (id: string) => void;
  onError: (message: string | null) => void;
}) {
  const indexing = useIndexingSpeed(onError);
  const parts = useMemo(
    () => screen.parts.map((p) => ({ tab: p.tab, ids: sectionsAt(p, level) })),
    [screen, level],
  );
  const ids = useMemo(() => parts.flatMap((p) => p.ids), [parts]);
  const styles = useMemo(
    () =>
      `.setup-set [data-settings-section]:not(${ids.map((id) => `#${id}`).join(",")}):not([data-settings-section] *){display:none!important}` +
      sectionIconStyles(ids),
    [ids],
  );

  // Which of the sections are there: one can come late, after a slow read or a switch on this screen.
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  const [there, setThere] = useState(0);
  const [waited, setWaited] = useState(false);
  useLayoutEffect(() => {
    if (!page) return;
    const read = () => setThere(ids.filter((id) => page.querySelector(`#${id}`)).length);
    read();
    const seen = new MutationObserver(read);
    seen.observe(page, { childList: true, subtree: true });
    const timer = setTimeout(() => setWaited(true), PATIENCE_MS);
    return () => {
      seen.disconnect();
      clearTimeout(timer);
    };
  }, [page, ids]);

  return (
    <div>
      <style>{styles}</style>
      <div
        ref={setPage}
        className="setup-set pm-set pm-settings-page"
        data-layout="board"
        data-parts={parts.length}
        data-column={screen.column || undefined}
        data-count={there}
      >
        {parts.map(({ tab }) => (
          <div key={tab} className="setup-set-part pm-set-content">
            {tab === "connectors" ? (
              // The page's one setting that isn't an account; the accounts have a step of their own.
              <IndexingSpeedControl
                value={indexing.speed}
                onChange={(s) => void indexing.change(s)}
              />
            ) : (
              <SettingsPage
                tab={tab}
                features={features}
                indexing={indexing}
                onTab={onTab}
                onLocate={onSection}
                onRunSetup={() => {}}
              />
            )}
          </div>
        ))}
      </div>
      {there === 0 && waited && (
        <p className="text-sm text-ink3">{say("There is nothing to choose here yet.")}</p>
      )}
    </div>
  );
}
