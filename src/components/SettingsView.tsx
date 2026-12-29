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
  visibleGroups,
  type SettingsTab,
} from "./settings/registry";
import { useSettingsPending } from "../lib/settingsPending";
import { SavedTick } from "./settings/SavedTick";
import { Button, Callout, cn, Modal, NavItem } from "./ui";

interface Props {
  onClose: () => void;
  /** Open setup again over this vault. Closes Settings; it changes nothing by itself. */
  onRunSetup: () => void;
  /** The page Settings opens on; General when omitted. Read once, when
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

  // A deep link names an element on the page; the page may still be reading its data, so look for
  // it for a few seconds, then give up quietly (the tab itself is already open).
  useEffect(() => {
    if (!initialSection) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (contentRef.current?.querySelector(`#${CSS.escape(initialSection)}`)) {
        scrollToSection(initialSection, true);
      } else if (tries++ < 30) {
        timer = setTimeout(look, 100);
      }
    };
    look();
    return () => clearTimeout(timer);
    // Once, when Settings opens: `scrollToSection` is a fresh function on every render.
  }, [initialSection]);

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

  // ── Settings: a left-rail, tabbed surface. Every tab saves as it changes. ────────────────────
  return (
    // Settings is a dialog, and now says so. It was a hand-rolled panel with NO `role="dialog"`, no
    // accessible name, no focus trap, no focus restore and — the one users could feel — no Escape at
    // all, sitting under a scrim App.tsx supplied a level up. `Modal` brings all of that, and its
    // scrim-mousedown guard is the same `e.target === e.currentTarget` check this hand-rolled one
    // used (mouseDOWN, not click, so releasing outside after a text selection or a slider drag that
    // STARTED inside can't close the window mid-gesture).
    //
    // The matching deletion is App.tsx's own scrim wrapper: Modal brings its own, and two would
    // double-darken. What stays there is `SettingsPendingProvider`, which is not a dialog concern.
    <Modal
      open
      onClose={requestClose}
      widthClassName="max-w-3xl"
      heightClassName="max-h-[90vh]"
      // The rail and the content pane each scroll; the window itself must not.
      overflowClassName="overflow-hidden"
      className="flex flex-col"
      labelledBy={titleId}
    >
      {/* The window header carries the title only. Its old subtitle ("your API key lives in the
          OS keychain…") was AI-tab material shown on every tab; it now sits in that tab's
          "About your API keys" disclosure, next to the keys it describes. */}
      <div className="shrink-0 border-b border-border px-6 py-4">
        <h1 id={titleId} className="font-head text-lg font-semibold text-ink">
          Settings
        </h1>
      </div>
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
        <nav className="w-52 shrink-0 overflow-y-auto border-r border-border p-3">
          {visibleGroups(SETTINGS_GROUPS, features).map((group, gi) => {
            const headerId = group.header
              ? `settings-group-${group.header.toLowerCase()}`
              : undefined;
            return (
              <div
                key={group.header ?? "top"}
                className={gi > 0 ? "mt-4" : undefined}
                role={group.header ? "group" : undefined}
                aria-labelledby={headerId}
              >
                {group.header && (
                  <div
                    id={headerId}
                    className="px-3 pb-1 font-mono text-[0.625rem] font-medium uppercase tracking-wider text-ink4"
                  >
                    {group.header}
                  </div>
                )}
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
                        {/* The active tab's sub-nav: it animates open via the grid 0fr↔1fr trick and
                            is kept mounted-but-collapsed (and non-interactive) for the others, so
                            switching tabs slides smoothly. Tabs with no sections render nothing. */}
                        {t.sections.length > 0 && (
                          <div
                            className="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
                            style={{ gridTemplateRows: active ? "1fr" : "0fr" }}
                          >
                            <div className="overflow-hidden">
                              <div
                                className={cn(
                                  "mt-0.5 flex flex-col gap-0.5 pb-1 pl-6",
                                  !active && "pointer-events-none",
                                )}
                                aria-hidden={!active}
                              >
                                {t.sections.map((s) => (
                                  <button
                                    key={s.id}
                                    type="button"
                                    tabIndex={active ? 0 : -1}
                                    onClick={() => scrollToSection(s.id)}
                                    className={cn(
                                      "truncate border-l-2 py-1 pl-3 text-left text-xs transition-colors",
                                      active && activeSectionId === s.id
                                        ? "border-accent text-ink"
                                        : "border-transparent text-ink4 hover:text-ink2",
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

        <div
          ref={contentRef}
          className="min-w-0 flex-1 overflow-y-auto px-6 py-4 [&>*:first-child]:mt-0 [&>*:first-child]:border-t-0 [&>*:first-child]:pt-0"
        >
          {tab === "look" && <LookSettings />}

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
            <>
              <ConnectorsSettings
                indexingSpeed={indexingSpeed}
                onChangeIndexingSpeed={(s) => void changeIndexingSpeed(s)}
              />
            </>
          )}

          {tab === "apps" && features.apps && <ConnectedApps />}

          {tab === "data" && <DataSecuritySettings />}

          {tab === "backup" && <BackupSettings />}

          {tab === "storage" && <StorageSettings onNavigate={(t) => selectTab(t as SettingsTab)} />}

          {tab === "developer" && <DeveloperSettings onOpenDev={onOpenDev} />}
        </div>
      </div>

      <div className="shrink-0 border-t border-border px-6 py-4">
        {error && (
          <Callout as="p" size="md" className="mb-3">
            {error}
          </Callout>
        )}
        {/* No Save button: every setting saves as it changes, the footer's tick confirms each one,
            and leaving a tab commits whatever was still being typed (see `leaveTab`). A Save
            beside Done pressed nothing but the tick, and implied the rest hadn't saved.

            Dialogs a tab opens (the per-tab reset confirmations, the re-index progress, the three
            remove-my-data steps) render INSIDE this one, and that placement is load-bearing:
            `useDialogLayer`'s topmost rule is DOM containment, so a sibling would not shadow
            Settings and one Escape would close both. */}
        <div className="flex items-center justify-between gap-3">
          <SavedTick pendingLabels={pending?.labelsForTab(tab) ?? []} />
          <Button variant="primary" onClick={requestClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}
