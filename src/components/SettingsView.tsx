// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CalendarAsk } from "../lib/calendarAsk";
import { getSettings, setIndexingSpeed } from "../lib/ipc";
import { localAiShown, useLocalAiSwitch } from "../lib/localAiSwitch";
import { useMeetingsOn, useVoiceInputOn } from "../lib/dictation/on";
import { APP_SUGGESTED, useAppSuggested } from "../lib/appSuggestions";
import { useMcpOffered } from "../lib/mcpOffered";
import { BackupSettings } from "./BackupSettings";
import { AttentionDot } from "./AttentionDot";
import { ConnectorsSettings } from "./ConnectorsSettings";
import { LocalAiSettings } from "./localai/LocalAiSettings";
import { AssistantSettings } from "./assistant/AssistantSettings";
import { AiModelsSettings } from "./settings/AiModelsSettings";
import { ConnectedApps } from "./settings/ConnectedApps";
import { DataSecuritySettings } from "./settings/DataSecuritySettings";
import { DeveloperSettings } from "./settings/DeveloperSettings";
import { LookSettings } from "./settings/LookSettings";
import { GeneralSettings } from "./settings/GeneralSettings";
import { AccessibilitySettings } from "./settings/AccessibilitySettings";
import { SearchSettings } from "./settings/SearchSettings";
import { VoiceSettings } from "./settings/VoiceSettings";
import { ModNoticeStrips } from "./mods/ModNoticeStrips";
import { ModsStrips } from "./mods/ModsStrips";
import { PinboardMoveStrips } from "./mods/PinboardMoveStrips";
import { FileRunStrip } from "./FileRunStrip";
import { SignInStrip } from "./SignInStrip";
import { StorageSettings } from "./StorageSettings";
import { VaultChangeFailedStrip } from "./VaultChange";
import { useSettingsLayout } from "../lib/settingsLayout";
import { scrollBehavior } from "../theme";
import {
  fallbackTab,
  RESET_SECTION,
  sectionsFor,
  SETTINGS_GROUPS,
  SETTINGS_TABS,
  visibleGroups,
  type SettingsHit,
  type SettingsTab,
} from "./settings/registry";
import { useSettingsPending } from "../lib/settingsPending";
import { ChosenSection } from "./settings/chosenSection";
import { useConnectorGrouping } from "../lib/connectorGrouping";
import { WalkBar, WalkEnd, WalkPages, WalkStart } from "./settings/SettingsWalk";
import { pageBeside, pageToShow, readWalk, stopsOf, writeWalk, type Walk } from "./settings/walk";
import { SectionList, useSectionsHere } from "./settings/SectionList";
import { sectionIconStyles } from "./settings/sectionIcons";
import { SavedTick } from "./settings/SavedTick";
import { SettingsSearch } from "./settings/SettingsSearch";
import { Button, Callout, Modal, NavItem } from "./ui";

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
  /** Open with "Go through all settings", as the end of setup does. Read once, when Settings opens. */
  initialWalk?: boolean;
  /** Jump to the Teach tab — closes Settings and navigates (after an AI-memory import). */
  onOpenTeach?: () => void;
  /** Hand the undo of a change to an event to the Calendar tab (#1447) — closes Settings and navigates. */
  onCalendar?: (ask: CalendarAsk) => void;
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
  initialWalk = false,
  onOpenDev,
  onOpenTeach,
  onCalendar,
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
  const features = {
    localAi: localAiShown(localAi),
    apps: useMcpOffered(),
    voice: [useVoiceInputOn(), useMeetingsOn()].includes(true),
    connectorsBy: useConnectorGrouping(),
  };
  const appSuggested = useAppSuggested();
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
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  const onPage = useCallback((el: HTMLDivElement | null) => {
    contentRef.current = el;
    setPage(el);
  }, []);
  // How a page shows its sections. Beside: the list of them, and the open one to its right (in a narrow
  // window, the list and then the section). Board: all of them at once, as panels.
  // "Go through all settings": its start, a walk under way, or its end; null while Settings is itself.
  const [walk, setWalk] = useState<"start" | Walk | "end" | null>(initialWalk ? "start" : null);
  const walking = walk !== null && typeof walk === "object" ? walk : null;
  const asChosen = useSettingsLayout();
  const layout = walking ? "beside" : asChosen;
  const sections = useSectionsHere(page, tab);
  const beside = layout === "beside" && sections.length > 1;
  // The section picked, if one was. Where the list and the section both fit, the first is open until then.
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = sections.find((s) => s.id === picked)?.id ?? null;
  const stops = stopsOf(sections);
  const returnTo = walking && pageToShow(walking, features);
  const open = beside ? (chosen ?? (walking && stops[0]?.id) ?? sections[0].id) : null;
  const listRef = useRef<HTMLDivElement>(null);
  const toListRef = useRef<HTMLButtonElement>(null);
  // Edits on the current tab that save when you're done with them rather than per keystroke
  // (the backup schedule's "Keep last"), registered by their controls.
  const pending = useSettingsPending();

  /** The start and the end of the walk stand where the page would be: going to a page puts them away. */
  const showPage = () => setWalk((w) => (typeof w === "string" ? null : w));

  function applyTab(next: SettingsTab) {
    showPage();
    setTab(next);
    setPicked(null);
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
    void leaveTab(() => {
      applyTab(next);
      if (walking?.pages.includes(next)) keepWalk({ ...walking, page: next });
    });
  }

  function keepWalk(next: Walk) {
    setWalk(next);
    writeWalk(next);
  }

  /** A stop of the walk: a page, and a section of it (the first, where none is said). */
  function walkTo(on: Walk, page: SettingsTab, section: string | null) {
    void leaveTab(() => {
      if (page !== chosenTab) applyTab(page);
      setPicked(section);
      contentRef.current?.scrollTo({ top: 0 });
      keepWalk({ ...on, page, seen: section ? { ...on.seen, [page]: section } : on.seen });
    });
  }

  function walkOn(step: 1 | -1, wholePage = false) {
    if (!walking) return;
    const next = stops[stops.findIndex((s) => s.id === open) + step];
    if (next && open && !wholePage) return walkTo(walking, tab, next.id);
    const page = pageBeside(walking, features, step);
    // Back lands where the page was left.
    if (page) return walkTo(walking, page, step < 0 ? (walking.seen[page] ?? null) : null);
    void leaveTab(() => {
      if (step > 0) writeWalk(null);
      setWalk(step > 0 ? "end" : "start");
    });
  }

  /** Done, Escape or clicking outside: a tab switch that lands nowhere. */
  function requestClose() {
    void leaveTab(onClose);
  }

  /** Leave the open section for another, or for the list, committing what is still being typed on it. */
  function pickSection(id: string | null) {
    void leaveTab(() => {
      setPicked(id);
      setFocusNext(id ?? chosen);
    });
  }

  // In a narrow window the list and the section take each other's place, so the keyboard goes along: to the
  // way back, or to the row it came from. Side by side, both stay and so does the keyboard.
  const [focusNext, setFocusNext] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!focusNext) return;
    setFocusNext(null);
    if (picked) {
      contentRef.current?.scrollTo?.({ top: 0 });
      if (toListRef.current?.offsetParent) toListRef.current.focus();
    } else {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-section="${CSS.escape(focusNext)}"]`)
        ?.focus();
    }
  }, [focusNext, picked]);

  // Where a deep link, a search result or a link between sections is headed. A new object each time, so
  // going to the same place twice goes there twice. `focus` takes the keyboard along: to the section's
  // heading if it asks for that (`tabIndex={-1}`), and after a search to what was found, heading or not.
  const [target, setTarget] = useState<{ id: string; focus?: "heading" | "found" } | null>(
    initialSection ? { id: initialSection, focus: "heading" } : null,
  );
  // What the search for a target reads while it waits, for its closure would hold an older render's.
  const shown = useRef({ tab, layout, chosen });
  useLayoutEffect(() => {
    shown.current = { tab, layout, chosen };
  });

  // Jump there AND say so. Scrolling alone is invisible feedback on a page short enough to fit, so a wash
  // says which one it is. Re-triggering on an already-washed one needs the class removed and the layout
  // flushed first, or the browser reuses the running animation.
  function reveal(el: HTMLElement, focus?: "heading" | "found") {
    el.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    el.classList.remove("pm-locate");
    void el.offsetWidth; // force a reflow so the re-added class restarts the animation
    el.classList.add("pm-locate");
    el.addEventListener("animationend", () => el.classList.remove("pm-locate"), { once: true });
    if (!focus) return;
    const labelled = el.getAttribute("aria-labelledby");
    const heading = labelled ? document.getElementById(labelled) : null;
    if (heading?.getAttribute("tabindex") === "-1") heading.focus({ preventScroll: true });
    if (focus === "found" && !el.contains(document.activeElement)) {
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
      el.focus({ preventScroll: true });
    }
  }

  // The page may still be reading its data, so look for the element for a few seconds, then give up
  // quietly (the page itself is already open). If it is in a section that isn't open, open that first.
  useEffect(() => {
    if (!target) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const el = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(target.id)}`);
      const now = shown.current;
      const section =
        now.layout === "beside" && el
          ? [...sectionsFor(now.tab), RESET_SECTION].find((s) => el.closest(`#${CSS.escape(s.id)}`))
              ?.id
          : undefined;
      if (el && (!section || section === now.chosen)) {
        reveal(el, target.focus);
        return;
      }
      if (section) setPicked(section);
      if (tries++ < 30) timer = setTimeout(look, el ? 0 : 100);
      // A jump to an id nothing carries does nothing at all, which is invisible: say so while
      // developing, where a renamed anchor would otherwise ship as a dead link.
      else if (import.meta.env.DEV) console.warn(`Settings: no #${target.id}`);
    };
    look();
    return () => clearTimeout(timer);
  }, [target]);

  function pickHit(hit: SettingsHit) {
    void leaveTab(() => {
      if (hit.tab !== tab) applyTab(hit.tab);
      showPage();
      setTarget({ id: hit.section ?? PAGE_TITLE_ID, focus: "found" });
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
  // Every section stays mounted, the ones not open hidden: syncs, listeners and half-typed text in them go
  // on. By rule rather than by attribute, because the sections are drawn by the pages themselves.
  const pageStyles = useMemo(() => {
    const ids = sections.map((s) => s.id);
    const others = open ? ids.filter((id) => id !== open).map((id) => `#${id}`) : [];
    const hide = others.length > 0 ? `${others.join(",")}{display:none!important}` : "";
    return sectionIconStyles(ids) + hide;
  }, [sections, open]);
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
            {walking && (
              <Button
                variant="tertiary"
                size="sm"
                className="mt-1"
                onClick={() => void leaveTab(() => setWalk(null))}
              >
                Show all of Settings
              </Button>
            )}
          </div>
          {walking && (
            <WalkPages
              walk={walking}
              features={features}
              stops={tab === walking.page ? stops : []}
              open={open}
              onPage={(page) => walkTo(walking, page, null)}
              onSection={(id) => walkTo(walking, tab, id)}
            />
          )}
          {!walking && (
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
                          return (
                            <div key={t.id}>
                              <NavItem
                                active={walk === null && tab === t.id}
                                onClick={() => selectTab(t.id)}
                                leading={<t.Icon className="h-4 w-4" />}
                                trailing={
                                  // The same quiet dot the sidebar's Settings row carries (#437), so
                                  // following one leads to the other rather than to a dead end.
                                  appSuggested && t.id === "assistant" ? (
                                    <AttentionDot label={APP_SUGGESTED} />
                                  ) : betterFit && t.id === "localai" ? (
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
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </nav>
            </SettingsSearch>
          )}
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
          <div ref={onPage} className="pm-page pm-set min-h-0 flex-1 overflow-y-auto">
            <style>{pageStyles}</style>
            {walk === "start" && (
              <WalkStart
                features={features}
                stopped={readWalk()}
                onStart={(pages) => walkTo({ pages, page: pages[0], seen: {} }, pages[0], null)}
                onGoOn={(kept) => {
                  const page = pageToShow(kept, features);
                  if (page) walkTo(kept, page, kept.seen[page] ?? null);
                }}
                onCancel={() => setWalk(null)}
              />
            )}
            {walk === "end" && <WalkEnd onClose={requestClose} onSettings={() => setWalk(null)} />}
            {(walk === null || walking) && (
              <div
                className="pm-settings-page"
                data-walk={walking !== null || undefined}
                data-layout={sections.length > 1 ? layout : undefined}
                data-picked={chosen !== null || undefined}
              >
                <h2
                  id={PAGE_TITLE_ID}
                  tabIndex={-1}
                  className="pm-h1 pm-set-title font-head text-ink"
                >
                  {title}
                </h2>
                {beside && (
                  <div ref={listRef} className="pm-set-list">
                    <SectionList
                      title={title ?? ""}
                      sections={sections}
                      open={open}
                      onPick={pickSection}
                    />
                  </div>
                )}
                <ChosenSection value={open}>
                  <div className="pm-set-content">
                    {beside && (
                      <button
                        ref={toListRef}
                        type="button"
                        onClick={() => pickSection(null)}
                        className="pm-set-back text-sm text-ink2"
                      >
                        <span aria-hidden>‹ </span>All of {title}
                      </button>
                    )}
                    {tab === "look" && (
                      <LookSettings onOpenAccessibility={() => selectTab("accessibility")} />
                    )}

                    {tab === "general" && (
                      <GeneralSettings
                        onRunSetup={onRunSetup}
                        onWalk={walking ? undefined : () => void leaveTab(() => setWalk("start"))}
                      />
                    )}

                    {tab === "accessibility" && <AccessibilitySettings />}

                    {tab === "ai" && (
                      <AiModelsSettings
                        onOpenTeach={onOpenTeach}
                        onOpenLocalAi={() => selectTab("localai")}
                      />
                    )}

                    {tab === "assistant" && (
                      <AssistantSettings
                        onCalendar={onCalendar}
                        onOpenModels={() => {
                          selectTab("ai");
                          setTarget({ id: "sec-ai-route-assistant", focus: "heading" });
                        }}
                      />
                    )}

                    {tab === "localai" && features.localAi && (
                      <LocalAiSettings
                        onBetterFitChange={onBetterFitChange}
                        onLocate={(id) => setTarget({ id })}
                        onOpenAiModels={() => selectTab("ai")}
                      />
                    )}

                    {tab === "search" && <SearchSettings />}

                    {tab === "voice" && features.voice && <VoiceSettings />}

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
                </ChosenSection>
              </div>
            )}
          </div>
          {walking && (
            <div className="shrink-0 border-t border-rule">
              <WalkBar
                walk={walking}
                features={features}
                stops={stops}
                open={open}
                returnTo={tab === walking.page ? null : returnTo}
                waiting={sectionsFor(tab).length > 0 && sections.length === 0}
                onBack={() => walkOn(-1)}
                onSkip={() => walkOn(1, true)}
                onNext={() => walkOn(1)}
                onReturn={(page) => walkTo(walking, page, walking.seen[page] ?? null)}
              />
            </div>
          )}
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
