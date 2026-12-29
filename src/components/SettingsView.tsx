// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useId, useRef, useState } from "react";
import { getSettings, setIndexingSpeed } from "../lib/ipc";
import { localAiShown, useLocalAiSwitch } from "../lib/localAiSwitch";
import { useMcpOffered } from "../lib/mcpOffered";
import { BackupSettings } from "./BackupSettings";
import { AttentionDot } from "./Sidebar";
import { ConnectorsSettings } from "./ConnectorsSettings";
import { LocalAiSettings } from "./localai/LocalAiSettings";
import { AiModelsSettings } from "./settings/AiModelsSettings";
import { ConnectedApps } from "./settings/ConnectedApps";
import { DataSecuritySettings } from "./settings/DataSecuritySettings";
import { DeveloperSettings } from "./settings/DeveloperSettings";
import { LookSettings } from "./settings/LookSettings";
import { GeneralSettings } from "./settings/GeneralSettings";
import { AccessibilitySettings } from "./settings/AccessibilitySettings";
import { SearchSettings } from "./settings/SearchSettings";
import { ModNoticeStrips } from "./mods/ModNoticeStrips";
import { ModsStrips } from "./mods/ModsStrips";
import { PinboardMoveStrips } from "./mods/PinboardMoveStrips";
import { FileRunStrip } from "./FileRunStrip";
import { SignInStrip } from "./SignInStrip";
import { StorageSettings } from "./StorageSettings";
import { VaultChangeFailedStrip } from "./VaultChange";
import { useScrollSpy } from "../lib/useScrollSpy";
import { scrollBehavior } from "../theme";
import {
  fallbackTab,
  SETTINGS_GROUPS,
  sectionsFor,
  SETTINGS_TABS,
  visibleGroups,
  type SettingsHit,
  type SettingsTab,
} from "./settings/registry";
import { useSettingsPending } from "../lib/settingsPending";
import { SavedTick } from "./settings/SavedTick";
import { SettingsSearch } from "./settings/SettingsSearch";
import { Button, Callout, cn, Modal, NavItem } from "./ui";

/** The page's own heading, where a search result for a whole page puts the keyboard. */
const PAGE_TITLE_ID = "settings-page-title";

interface Props {
  onClose: () => void;
  /** Open setup again over this vault. Closes Settings; it changes nothing by itself. */
  onRunSetup: () => void;
  /** The page Settings opens on; Look when omitted. Read once, when
   *  Settings opens: a page that isn't on the rail (Local AI while it is off) falls back like any
   *  other vanished tab. */
  initialTab?: SettingsTab;
  /** An element on that page to scroll to once it is drawn (the not-working card's "Edit my list"
   *  lands on the role's own list). Read once, when Settings opens. */
  initialSection?: string | null;
  /** Jump to the Dev tab (issue #78) — closes Settings and navigates. */
  onOpenDev?: () => void;
  /** Jump to the Teach tab — closes Settings and navigates (after an AI-memory import). */
  onOpenTeach?: () => void;
  /** A better-fitting local model is available (#437) — marks the Local AI tab row. */
  betterFit?: boolean;
  /** A connected Google account predates the Sheets permission — marks the Connectors tab row. */
  sheetsNudge?: boolean;
  /** A contacts account (Google's or Apple's) signed PM out — marks the Connectors tab row too. */
  contactsNudge?: boolean;
  /** Re-read that suggestion after the Local AI tab acts on or dismisses it, so the dots clear
   *  without waiting for the next navigation. */
  onBetterFitChange?: () => void;
}

export function SettingsView({
  onClose,
  onRunSetup,
  initialTab,
  initialSection,
  onOpenDev,
  onOpenTeach,
  betterFit,
  sheetsNudge,
  contactsNudge,
  onBetterFitChange,
}: Props) {
  // The window's own heading, wired to the dialog through `labelledBy` so a screen reader announces
  // "Settings, dialog" instead of a bare "dialog".
  const titleId = useId();
  // The Local AI switch (D7). It decides whether the Local AI tab exists.
  const localAi = useLocalAiSwitch();
  // Whether this computer offers connected apps: the rail leaves that page out where it doesn't.
  const features = { localAi: localAiShown(localAi), apps: useMcpOffered() };
  const [error, setError] = useState<string | null>(null);
  // Indexing speed: "fast" (default) or "gentle" (paced for low-end machines).
  const [indexingSpeed, setIndexingSpeedState] = useState<"fast" | "gentle">("fast");
  // Active tab. The scrolling content pane is reset to the top on a
  // tab change so each tab opens from its first section.
  const [chosenTab, setTab] = useState<SettingsTab>(initialTab ?? "look");
  // The tab on screen. A chosen tab can vanish under the reader — switching Local AI off from its
  // own tab is how — and they then stand on the first tab left in its group, AI & Models, where
  // the way back on is. Derived rather than written back, so no render ever shows a vanished tab;
  // and until the switch has answered, the chosen tab stands (it could only be one that was shown).
  const tab = localAi === null ? chosenTab : fallbackTab(chosenTab, SETTINGS_GROUPS, features);
  const contentRef = useRef<HTMLDivElement>(null);
  // Edits on the current tab that save when you're done with them rather than per keystroke
  // (the backup schedule's "Keep last"), registered by their controls.
  const pending = useSettingsPending();

  function applyTab(next: SettingsTab) {
    setTab(next);
    contentRef.current?.scrollTo({ top: 0 });
  }

  /** Leave this tab — for another, or out of Settings — committing anything still on it first.
   *  Settings has no Save button: every control writes as it changes, and the few that wait for you
   *  to finish typing are committed here, so leaving is the save and nothing is ever discarded. A
   *  commit that fails keeps you on the tab, where its error shows. */
  async function leaveTab(go: () => void) {
    if ((pending?.labelsForTab(tab) ?? []).length > 0) {
      try {
        await pending?.saveTab(tab);
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    go();
  }

  function selectTab(next: SettingsTab) {
    void leaveTab(() => applyTab(next));
  }

  /** Done, Escape or clicking outside: a tab switch that lands nowhere. */
  function requestClose() {
    void leaveTab(onClose);
  }

  // The active tab's in-rail sub-nav: scroll-spy lights the section currently in view; clicking a
  // sub-item scrolls its section to the top of the pane. Self-contained tabs have no sections, so the
  // hook simply finds no anchors and stays inert.
  const activeSectionId = useScrollSpy(
    contentRef,
    sectionsFor(tab).map((s) => s.id),
  );

  // Jump to a section AND say so. Scrolling alone is invisible feedback on a tab short enough to fit
  // — the click "did nothing", which is how this control read on most tabs. The wash fires either
  // way, so the sub-nav always answers "which one is that?" and doubles as a locator rather than
  // being purely a scroll shortcut. Re-triggering on an already-washed section needs the class
  // removed and the layout flushed first, or the browser reuses the running animation.
  function scrollToSection(id: string, moveFocus = false) {
    const el = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!el) {
      // A jump to an id nothing carries does nothing at all, which is invisible — say so while
      // developing, where a renamed anchor would otherwise ship as a dead link.
      if (import.meta.env.DEV) console.warn(`scrollToSection: no #${id}`);
      return;
    }
    el.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    el.classList.remove("pm-locate");
    void el.offsetWidth; // force a reflow so the re-added class restarts the animation
    el.classList.add("pm-locate");
    el.addEventListener("animationend", () => el.classList.remove("pm-locate"), { once: true });
    // A deep link (the not-working card's "Edit my list") lands a keyboard or screen-reader person
    // on the section's heading, not at the start of Settings. Only a heading that opted in with
    // tabIndex={-1} takes focus, so no other section changes.
    if (moveFocus) {
      const labelled = el.getAttribute("aria-labelledby");
      const heading = labelled ? document.getElementById(labelled) : null;
      if (heading?.getAttribute("tabindex") === "-1") heading.focus({ preventScroll: true });
    }
  }

  // Where a deep link or a search result is headed. A new object each time, so picking the same
  // result twice goes there twice.
  const [target, setTarget] = useState(
    initialSection ? { id: initialSection, searched: false } : null,
  );

  // The page may still be reading its data, so look for the element for a few seconds, then give up
  // quietly (the page itself is already open).
  useEffect(() => {
    if (!target) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const el = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(target.id)}`);
      if (el) {
        scrollToSection(target.id, true);
        // A search began in the box, so the keyboard goes to what was found, heading or not.
        if (target.searched && !el.contains(document.activeElement)) {
          if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
          el.focus({ preventScroll: true });
        }
      } else if (tries++ < 30) {
        timer = setTimeout(look, 100);
      }
    };
    look();
    return () => clearTimeout(timer);
    // Once for each target: `scrollToSection` is a fresh function on every render.
  }, [target]);

  function pickHit(hit: SettingsHit) {
    void leaveTab(() => {
      if (hit.tab !== tab) applyTab(hit.tab);
      setTarget({ id: hit.section ?? PAGE_TITLE_ID, searched: true });
    });
  }

  useEffect(() => {
    void (async () => {
      try {
        const settings = await getSettings();
        setIndexingSpeedState(settings.indexing_speed === "gentle" ? "gentle" : "fast");
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  async function changeIndexingSpeed(next: "fast" | "gentle") {
    setError(null);
    const prev = indexingSpeed;
    setIndexingSpeedState(next); // optimistic — revert if the write fails
    try {
      await setIndexingSpeed(next);
    } catch (e) {
      setIndexingSpeedState(prev);
      setError(String(e));
    }
  }

  // ── Settings: a rail of pages beside the page you are on. Every page saves as it changes. ────────
  const title = SETTINGS_TABS.find((t) => t.id === tab)?.label;
  return (
    // Settings is a dialog: `Modal` brings its name, the focus trap, focus restore and Escape. It
    // fills the window below the title bar, so it reads as a page of the app with a way back.
    //
    // App.tsx keeps `SettingsPendingProvider` around it, which is not a dialog concern.
    <Modal
      open
      onClose={requestClose}
      widthClassName="max-w-none"
      heightClassName="max-h-none"
      // The rail and the page each scroll; the window itself must not.
      overflowClassName="overflow-hidden"
      className="pm-settings pm-shell flex flex-col"
      style={{ position: "fixed", top: "2.25rem", right: 0, bottom: 0, left: 0 }}
      labelledBy={titleId}
    >
      {/* A browser sign-in started from a tab here, with its link for another browser. It has to
          be in here: the app's own strip is under this dialog's scrim. */}
      <SignInStrip />
      {/* A change to the vault that stopped half-way: App's copy is under this scrim too. */}
      <VaultChangeFailedStrip />
      {/* The safety list's notices (a mod paused or removed): App's copy is under this scrim too. */}
      <ModsStrips variant="app" />
      {/* What a mod said through `notify`: App's copy is under this scrim too. */}
      <ModNoticeStrips />
      {/* What PM says about the Pinboard's move into its mod: App's copy is under this scrim too. */}
      <PinboardMoveStrips />
      {/* An export or a backup to a file, begun here and left to go on: App's copy is under this scrim too. */}
      <FileRunStrip onBackupTab={tab === "backup"} />

      <div className="flex min-h-0 flex-1">
        <div className="pm-side flex w-60 shrink-0 flex-col max-[44rem]:w-48">
          <div className="shrink-0 px-3 pb-3 pt-3">
            <Button variant="tertiary" size="sm" onClick={requestClose}>
              <span aria-hidden>‹ </span>Back
            </Button>
            <h1 id={titleId} className="pm-h2 mt-2 px-2 font-head text-lg font-semibold text-ink">
              Settings
            </h1>
          </div>
          <SettingsSearch features={features} onPick={pickHit}>
            <nav aria-label="Settings pages" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              {visibleGroups(SETTINGS_GROUPS, features).map((group) => {
                const headerId = `settings-group-${group.header.toLowerCase().replace(/ /g, "-")}`;
                return (
                  <div
                    key={group.header}
                    className="mt-3 first:mt-1"
                    role="group"
                    aria-labelledby={headerId}
                  >
                    <div id={headerId} className="px-3 pb-1 text-xs font-semibold text-ink3">
                      {group.header}
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {group.tabs.map((t) => {
                        const active = tab === t.id;
                        return (
                          <div key={t.id}>
                            <NavItem
                              active={active}
                              onClick={() => selectTab(t.id)}
                              leading={<t.Icon className="h-4 w-4" />}
                              trailing={
                                // The same quiet dot the sidebar's Settings row carries (#437), so
                                // following one leads to the other rather than to a dead end.
                                betterFit && t.id === "localai" ? (
                                  <AttentionDot label="A better-fitting local model is available" />
                                ) : sheetsNudge && t.id === "connectors" ? (
                                  <AttentionDot label="A Google account needs reconnecting to index Sheets" />
                                ) : contactsNudge && t.id === "connectors" ? (
                                  <AttentionDot label="A contacts account needs reconnecting" />
                                ) : undefined
                              }
                            >
                              {t.label}
                            </NavItem>
                            {/* The active page's sections: they animate open via the grid 0fr↔1fr
                                trick and are kept mounted but collapsed (and out of reach) for the
                                others, so switching pages slides smoothly. */}
                            {t.sections.length > 0 && (
                              <div
                                className="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
                                style={{ gridTemplateRows: active ? "1fr" : "0fr" }}
                              >
                                <div className="overflow-hidden">
                                  <div
                                    className={cn(
                                      "mt-0.5 flex flex-col gap-0.5 pb-1 pl-6",
                                      !active && "pointer-events-none invisible",
                                    )}
                                    aria-hidden={!active}
                                  >
                                    {t.sections.map((s) => (
                                      <button
                                        key={s.id}
                                        type="button"
                                        tabIndex={active ? 0 : -1}
                                        onClick={() => scrollToSection(s.id)}
                                        aria-current={
                                          active && activeSectionId === s.id
                                            ? "location"
                                            : undefined
                                        }
                                        className={cn(
                                          "truncate border-l-2 py-1 pl-3 text-left text-xs transition-colors",
                                          active && activeSectionId === s.id
                                            ? "border-accent font-semibold text-ink"
                                            : "border-transparent text-ink3 hover:text-ink",
                                        )}
                                      >
                                        {s.label}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
          </SettingsSearch>
          {/* No Save button: every setting saves as it changes, this tick confirms each one, and
              leaving a page commits whatever was still being typed (see `leaveTab`). */}
          <div className="mt-auto shrink-0 px-4 py-3">
            <SavedTick pendingLabels={pending?.labelsForTab(tab) ?? []} />
          </div>
        </div>

        {/* Dialogs a page opens (the reset confirmations, the re-index progress, the three
            remove-my-data steps) render INSIDE this one, and that placement is load-bearing:
            `useDialogLayer`'s topmost rule is DOM containment, so a sibling would not shadow
            Settings and one Escape would close both. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={contentRef} className="pm-page min-h-0 flex-1 overflow-y-auto">
            <div className="pm-settings-page max-w-[56rem] px-6 pb-16 pt-8 min-[60rem]:px-12">
              <h2 id={PAGE_TITLE_ID} tabIndex={-1} className="pm-h1 mb-8 font-head text-ink">
                {title}
              </h2>
              <div className="[&>*:first-child]:mt-0 [&>*:first-child]:border-t-0 [&>*:first-child]:pt-0">
                {tab === "look" && (
                  <LookSettings onOpenAccessibility={() => selectTab("accessibility")} />
                )}

                {tab === "general" && <GeneralSettings onRunSetup={onRunSetup} />}

                {tab === "accessibility" && <AccessibilitySettings />}

                {tab === "ai" && (
                  <AiModelsSettings
                    onOpenTeach={onOpenTeach}
                    onOpenLocalAi={() => selectTab("localai")}
                  />
                )}

                {tab === "localai" && features.localAi && (
                  <LocalAiSettings
                    onBetterFitChange={onBetterFitChange}
                    onLocate={scrollToSection}
                    onOpenAiModels={() => selectTab("ai")}
                  />
                )}

                {tab === "search" && <SearchSettings />}

                {tab === "connectors" && (
                  <ConnectorsSettings
                    indexingSpeed={indexingSpeed}
                    onChangeIndexingSpeed={(s) => void changeIndexingSpeed(s)}
                  />
                )}

                {tab === "apps" && features.apps && <ConnectedApps />}

                {tab === "data" && <DataSecuritySettings />}

                {tab === "backup" && <BackupSettings />}

                {tab === "storage" && (
                  <StorageSettings onNavigate={(t) => selectTab(t as SettingsTab)} />
                )}

                {tab === "developer" && <DeveloperSettings onOpenDev={onOpenDev} />}
              </div>
            </div>
          </div>
          {error && (
            <div className="shrink-0 border-t border-border bg-bg px-6 py-3">
              <Callout as="p" size="md">
                {error}
              </Callout>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
