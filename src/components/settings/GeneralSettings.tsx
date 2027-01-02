// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { useHelp } from "../../lib/help";
import { getTimeZoneSetting, setTimeZone, setTimeZoneMode } from "../../lib/ipc";
import {
  clearZoneWas,
  followWaiting,
  readZoneWas,
  zoneNoticeText,
  zoneWasText,
} from "../../lib/timeZoneMode";
import type { TimeZoneMode } from "../../lib/types";
import { canCheckLocationAgain, locationStatusText } from "../../lib/travelCheck";
import { useNowTick } from "../../lib/useNowTick";
import { focusViewPrefsAreDefault, resetFocusViewPrefs } from "../../lib/focusPrefs";
import {
  calendarFiltersAreDefault,
  readOpenOn,
  readSwipeDays,
  resetCalendarFilters,
  SWIPE_DAYS_MIN,
  writeOpenOn,
  writeSwipeDays,
  type SwipeDays,
} from "../../lib/calendarPrefs";
import {
  chatSectionsAreDefault,
  resetChatSections,
  resetShowThinking,
  showThinkingIsDefault,
} from "../../lib/chatPrefs";
import {
  briefingPrefsAreDefault,
  readBriefingFloat,
  readBriefingInSidebar,
  resetBriefingPrefs,
  subscribeBriefingPrefs,
  writeBriefingFloat,
  writeBriefingInSidebar,
  type BriefingFloat,
} from "../../lib/briefingPrefs";
import { setBriefingWindowVisible } from "../../lib/ipc";
import { SwipeDaysSelect } from "../calendar/SwipeDaysSelect";
import { useModsNoticeFolded } from "../../lib/useModsNoticeFolded";
import { OpenAnywhereSettings } from "./OpenAnywhereSettings";
import { TrayIconRow } from "./TrayIconRow";
import { navPlacementIsDefault, resetNavPlacement, useNavPlacement } from "../../lib/nav";
import { useDeviceZone, useOptionalUserTime } from "../../theme";
import {
  Button,
  Callout,
  Explain,
  SectionInfo,
  SectionLabel,
  SegmentedControl,
  SettingRow,
  Toggle,
} from "../ui";
import { useMoreLanguages } from "../../lib/moreLanguages";
import { LanguageChoice } from "../LanguageChoice";
import { ResetLink, TabResetSection } from "./ResetControls";
import { ZoneSearchList } from "../calendar/ZoneSearchList";
import { zoneOption } from "../../lib/zoneLabel";
import { RegionFormatSettings } from "./RegionFormatSettings";
import { UpdateSettings } from "./UpdateSettings";
import { setAlphaReleases, useAlphaReleases } from "../../lib/alphaReleases";
import { chooseRegionFormat, onRegionFormat, regionFormat } from "../../lib/regionFormat";
import { say, sayAs } from "../../kit/lib/words";

/** The General Settings tab: Focus, the key that opens PM, the sidebar and calendar, time zone, help
 *  mode and the way back into setup. Everything here persists as it changes, so there is nothing to
 *  batch. Errors surface inline. How PM looks is on the Look page. */
export function GeneralSettings({ onRunSetup }: { onRunSetup: () => void }) {
  const help = useHelp();
  const languages = useMoreLanguages();
  // Where the Calendar tab opens. Stored as a mode string; surfaced as a plain on/off because
  // "today" is the default and "where I left it" is the opt-in.
  const [openOnLast, setOpenOnLast] = useState(() => readOpenOn() === "last");
  // How far a sideways swipe, and ← and →, move the day grids. Seeded once: the other writer, the
  // Calendar's Options, can't be opened under Settings, and the grids read the pref at each step
  // (`swipeDays`), so nothing needs telling when it changes.
  const [swipe, setSwipe] = useState<SwipeDays>(readSwipeDays);
  // Where the briefing shows, beyond the Focus tab. Both off by default. SUBSCRIBED, not read once:
  // the always-on-top window can be dismissed from its own ✕ or by the tray going off, and both of
  // those write the pref from outside this component (see the briefing://closed listener in App).
  const [briefingSidebar, setBriefingSidebar] = useState(readBriefingInSidebar);
  const [briefingFloat, setBriefingFloat] = useState<BriefingFloat>(readBriefingFloat);
  useEffect(
    () =>
      subscribeBriefingPrefs(() => {
        setBriefingSidebar(readBriefingInSidebar());
        setBriefingFloat(readBriefingFloat());
      }),
    [],
  );
  function changeBriefingSidebar(on: boolean) {
    setBriefingSidebar(on);
    writeBriefingInSidebar(on);
  }
  function changeBriefingFloat(mode: BriefingFloat) {
    setBriefingFloat(mode);
    writeBriefingFloat(mode);
    // The "always on top" level is a real OS window the Rust side owns, so tell it the state we
    // want. Explicitly SET, never toggle — a toggle asked to be "not on top" showed the hidden
    // window instead, which is how picking "inside PM" used to open both at once.
    void setBriefingWindowVisible(mode === "onTop").catch(() => {
      /* best-effort: the in-app levels don't need it and a failure must not block the setting */
    });
  }
  const [timeZone, setTimeZoneState] = useState("");
  // Auto or Manual, as STORED (#1172). It used to be guessed by comparing the saved zone with this
  // computer's, which after a trip called a stale Auto "Manual". A store that never recorded one is
  // Auto: the main window records it at its first reconcile.
  const [tzMode, setTzMode] = useState<TimeZoneMode>("auto");
  // Manual's zone is changed through the Calendar's searchable list, opened by a button so the row
  // stays a readable name rather than a ~400-entry list.
  const [pickingZone, setPickingZone] = useState(false);
  const changeZoneRef = useRef<HTMLButtonElement | null>(null);
  // This computer's zone, kept current: what Auto follows, shown live.
  const deviceZone = useDeviceZone();
  // The zone an upgrade to 3.214.0 switched away from, said here once, with a button to keep it.
  // Forgotten only once the line has been on screen: the time zone sits further down the page, so
  // opening General for something else mustn't use it up unseen. A webview with no IntersectionObserver
  // counts it as seen at once. Hidden as soon as the control changes.
  const [zoneWas, setZoneWas] = useState(readZoneWas);
  const zoneWasRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const line = zoneWasRef.current;
    if (!zoneWas || !line) return;
    if (typeof IntersectionObserver === "undefined") {
      clearZoneWas();
      return;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        clearZoneWas();
        seen.disconnect();
      },
      { threshold: 0.5 },
    );
    seen.observe(line);
    return () => seen.disconnect();
  }, [zoneWas]);
  // The shared time context (the main window's): the zone PM's "today" follows right now, which its
  // reconcile can move while Settings is open (so Manual starts from it, not from the read above),
  // and a zone Auto couldn't follow (one PM's backend doesn't know yet), said here too, where the
  // readout would otherwise claim PM follows it.
  const userTime = useOptionalUserTime();
  const zoneNotice = userTime?.notice;
  // Auto holds back a webview's UTC (or "Etc/Unknown") until the OS agrees: PM's "today" stays in
  // the zone in force, so the readout mustn't say it follows the computer's.
  const waiting = followWaiting(deviceZone, userTime?.timeZone || timeZone);
  const [error, setError] = useState<string | null>(null);
  // The travel check's location switch (spec 4.3): the context holds the opt-in and the latest
  // answer, and its switch drops the readings and, on opting in, asks for a read at once (the
  // system's prompt then appears while the person is here). The state line under it is status, so
  // it stays visible; what the switch does folds into the section's info.
  const travelLocation = userTime?.travelLocation;
  const setTravelLocationOn = userTime?.setTravelLocationOn;
  const checkTravelLocationAgain = userTime?.checkTravelLocationAgain;
  const [locationBusy, setLocationBusy] = useState(false);
  // "Check again" is waiting for its read: the line says so, and the button can't be pressed twice.
  const [locationChecking, setLocationChecking] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const minute = useNowTick();
  const locationLine = travelLocation
    ? locationChecking && travelLocation.optedIn === true
      ? say("Checking…")
      : locationStatusText(travelLocation.optedIn === true, travelLocation.state, minute)
    : null;
  // After a failed read PM waits an hour before trying by itself; this tries now.
  const offerCheckAgain =
    !!checkTravelLocationAgain &&
    travelLocation?.optedIn === true &&
    (locationChecking || canCheckLocationAgain(travelLocation.state?.status));
  const locationLineId = useId();

  useEffect(() => {
    let cancelled = false;
    getTimeZoneSetting()
      .then((s) => {
        if (cancelled) return;
        setTimeZoneState(s.zone);
        setTzMode(s.mode ?? "auto");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Time zone saves immediately. Manual stores the mode and the selected zone. Auto stores only the
  // mode: on the event, the main window's reconcile hands this computer's zone to
  // `follow_time_zone`, the one place that judges it. It never stores a guessed "UTC" (plan rule R6)
  // and waits for the OS to agree with a webview that says UTC, and a zone the backend can't use is
  // said in the notice and under the readout, not as an error here.
  function changeTz(mode: TimeZoneMode, zone: string) {
    setZoneWas(null);
    clearZoneWas();
    setPickingZone(false);
    setTzMode(mode);
    if (mode === "manual") setTimeZoneState(zone);
    void (async () => {
      await setTimeZoneMode(mode);
      if (mode === "manual") await setTimeZone(zone);
    })()
      .then(() => window.dispatchEvent(new Event("pm:settings-changed")))
      .catch((e) => setError(String(e)));
  }

  // --- Reset-to-default (#445) ---
  const briefingIsDefault =
    !briefingSidebar && briefingFloat === "off" && briefingPrefsAreDefault();
  // The Focus tab's view prefs (layout, Upcoming, panels) are set on the tab, not here — but "Reset
  // Focus" still restores them, so this section has to know whether there is anything to reset.
  // Subscribed: the Focus tab stays mounted and live behind the Settings overlay, so a read taken at
  // mount would go stale the moment the user changed something there and came back.
  const [focusViewDefault, setFocusViewDefault] = useState(focusViewPrefsAreDefault);
  useEffect(() => {
    const onChanged = () => setFocusViewDefault(focusViewPrefsAreDefault());
    window.addEventListener("pm:settings-changed", onChanged);
    return () => window.removeEventListener("pm:settings-changed", onChanged);
  }, []);
  const focusIsDefault = briefingIsDefault && focusViewDefault;
  const helpIsDefault = !help.enabled;
  // Which tabs the sidebar shows, and in what order. Pinned and hidden from a right-click on the tab
  // itself; only the Reset lives here. Live: the sidebar stays mounted behind this overlay.
  const sidebarIsDefault = navPlacementIsDefault(useNavPlacement());
  // What the Calendar's Options hide (done items, timed events, the Runway's events) is set there, not
  // here, but Reset shows it all again: they hide data, so a forgotten one must be undoable from
  // somewhere. Read again on the app-wide settings signal (which Reset sends), as the Focus prefs
  // above are.
  const [calendarFiltersDefault, setCalendarFiltersDefault] = useState(calendarFiltersAreDefault);
  useEffect(() => {
    const onChanged = () => setCalendarFiltersDefault(calendarFiltersAreDefault());
    window.addEventListener("pm:settings-changed", onChanged);
    return () => window.removeEventListener("pm:settings-changed", onChanged);
  }, []);
  const calendarIsDefault = !openOnLast && swipe === SWIPE_DAYS_MIN && calendarFiltersDefault;
  // The Chats-tab sidebar folds, same story as the Focus prefs above: the control lives beside what
  // it changes (one control, one home) and only the RESET lives here, so this needs the same live
  // subscription rather than a read at mount. There is no Chats section on this tab to hang a
  // dedicated ResetLink off, so the tab-level "Reset General" is its only home. The chat composer's
  // Thinking toggle rides the same flag: its only Settings presence is this tab-level reset.
  const [chatSectionsDefault, setChatSectionsDefault] = useState(
    () => chatSectionsAreDefault() && showThinkingIsDefault(),
  );
  useEffect(() => {
    const onChanged = () =>
      setChatSectionsDefault(chatSectionsAreDefault() && showThinkingIsDefault());
    window.addEventListener("pm:settings-changed", onChanged);
    return () => window.removeEventListener("pm:settings-changed", onChanged);
  }, []);
  // The Mods notice, folded on a mod's first screen by "Don't show this again". Its one home is the
  // row below (it appears only while folded); Reset General brings the notice back too.
  const modsNotice = useModsNoticeFolded();
  const alphasAreOff = !useAlphaReleases();
  const regionIsDefault = useSyncExternalStore(onRegionFormat, regionFormat) === "computer";
  // The whole tab, minus the deliberately-excluded time zone (device-derived, not a preference).
  const generalIsDefault =
    focusIsDefault &&
    calendarIsDefault &&
    chatSectionsDefault &&
    sidebarIsDefault &&
    !modsNotice.folded &&
    helpIsDefault &&
    regionIsDefault &&
    alphasAreOff;

  function resetFocus() {
    // Everything the Focus tab owns (layout, Upcoming mode / hours / days, panel visibility) —
    // the defaults live in focusPrefs beside the readers, so this never re-lists them.
    resetFocusViewPrefs();
    setFocusViewDefault(true);
    setBriefingSidebar(false);
    setBriefingFloat("off");
    resetBriefingPrefs();
    void setBriefingWindowVisible(false).catch(() => {});
  }
  function resetCalendar() {
    setOpenOnLast(false);
    writeOpenOn("today");
    setSwipe(SWIPE_DAYS_MIN);
    writeSwipeDays(SWIPE_DAYS_MIN);
    // What its Options hide, back to showing everything; the open Calendar follows on the signal.
    resetCalendarFilters();
    setCalendarFiltersDefault(true);
  }
  function resetGeneral() {
    resetFocus();
    resetCalendar();
    resetChatSections(); // the Chats-tab sidebar folds, back to density-derived
    resetShowThinking(); // the chat Thinking toggle, back to off
    setChatSectionsDefault(true);
    resetNavPlacement(); // every tab back where it ships: nothing pinned, hidden or moved
    help.setEnabled(false);
    chooseRegionFormat("computer");
    setAlphaReleases(false);
    void modsNotice.showAgain(); // the Mods notice, back on a new mod's first screen
    // Time zone is intentionally left alone — it's derived from the device, not a taste preference.
  }

  return (
    <>
      {error && <Callout className="mb-4">{error}</Callout>}

      {languages && (
        <div
          id="sec-general-language"
          data-settings-section
          className="pm-set-section"
          data-help="settings-language"
        >
          <SectionLabel
            explain={
              <Explain title={say("What changes with the language?")}>
                <p>
                  {say(
                    "Everything PM says, and what the assistant writes for you, such as the plan of the day. Your own files, mail and notes stay as they are, and a chat answers in the language you write in.",
                  )}
                </p>
                <p>
                  {say(
                    "How the clock, numbers and money are written is chosen under Region format. Whether search finds things across languages is chosen under Search.",
                  )}
                </p>
              </Explain>
            }
          >
            {say("Language")}
          </SectionLabel>
          <div className="mt-3">
            <LanguageChoice from="settings" />
          </div>
          <p className="mt-2 text-xs text-ink3">
            {say("PM loads its windows again. It takes a moment.")}
          </p>
        </div>
      )}

      <div id="sec-general-focus" data-settings-section className="pm-set-section">
        <SectionLabel
          action={!focusIsDefault && <ResetLink onReset={resetFocus} label={say("Reset Focus")} />}
          explain={
            <Explain
              title={say("Where are the Focus tab’s other controls?")}
              helpId="settings-focus"
            >
              <p>
                {say(
                  "Layout, Upcoming and panels are set on the Focus tab itself, beside what they change. Here you choose where the briefing shows outside that tab.",
                )}
              </p>
              <p>{say("Reset Focus puts all of it back, the tab’s own controls included.")}</p>
            </Explain>
          }
        >
          {say("Focus")}
        </SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow
            label={say("Show today’s briefing in the sidebar")}
            helpId="settings-briefing-sidebar"
          >
            {(a11y) => (
              <Toggle {...a11y} checked={briefingSidebar} onChange={changeBriefingSidebar} />
            )}
          </SettingRow>
          <SettingRow label={say("Floating briefing")} helpId="settings-briefing-window">
            {(a11y) => (
              <SegmentedControl
                {...a11y}
                value={briefingFloat}
                onChange={changeBriefingFloat}
                options={[
                  { value: "off", label: say("Off") },
                  {
                    value: "inApp",
                    label: say("Inside PM"),
                    title: say("A panel inside PM's own window"),
                  },
                  {
                    value: "onTop",
                    label: say("Always on top"),
                    title: say("A separate window that floats over other apps"),
                  },
                ]}
              />
            )}
          </SettingRow>
          <TrayIconRow helpId="settings-tray-icon" />
        </div>
      </div>

      <OpenAnywhereSettings />

      <div id="sec-general-nav" data-settings-section className="pm-set-section">
        <SectionLabel>{say("Sidebar and calendar")}</SectionLabel>
        <div className="pm-set-rows mt-4">
          {/* The tabs are pinned, hidden and moved where they are, from a right-click or a hold in
            the sidebar (one control, one home), so this row holds only the way back. The
            description says where the controls are: without it, the old Teach and Map
            switches that used to sit here would simply have vanished. The button stays when there
            is nothing to undo, disabled, so the row still says it exists. */}
          <SettingRow
            label={say("Sidebar tabs")}
            helpId="settings-sidebar-placement"
            description={say(
              "Right-click a tab to pin or hide it. Hold it for a second to drag it.",
            )}
            explain={
              <Explain title={say("How do pinned tabs work?")}>
                <p>
                  {say(
                    "Pinned tabs sit at the top. With a tab pinned, dragging another above the dashed line pins it, and dragging below the line unpins it.",
                  )}
                </p>
              </Explain>
            }
          >
            {(a11y) => (
              <Button
                size="sm"
                aria-describedby={a11y["aria-describedby"]}
                disabled={sidebarIsDefault}
                onClick={resetNavPlacement}
                className="shrink-0"
              >
                {say("Reset sidebar placement")}
              </Button>
            )}
          </SettingRow>
          <SettingRow
            label={say("Calendar opens where you left it")}
            helpId="settings-calendar-open-on"
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={openOnLast}
                onChange={(v) => {
                  setOpenOnLast(v);
                  writeOpenOn(v ? "last" : "today");
                }}
              />
            )}
          </SettingRow>
          <SettingRow
            label={say("← → and side scroll move the calendar")}
            helpId="settings-calendar-swipe-days"
          >
            {(a11y) => (
              <SwipeDaysSelect
                {...a11y}
                value={swipe}
                onChange={(d) => {
                  setSwipe(d);
                  writeSwipeDays(d);
                }}
              />
            )}
          </SettingRow>
        </div>
        {modsNotice.folded && (
          <div className="mt-4">
            <SettingRow
              label={say("Mods notice")}
              helpId="settings-mods-notice"
              description={say("It is folded to one line on a new mod's first screen.")}
              spacing="none"
            >
              {(a11y) => (
                <Button
                  size="sm"
                  aria-describedby={a11y["aria-describedby"]}
                  onClick={() => void modsNotice.showAgain()}
                  className="shrink-0"
                >
                  {say("Show it again")}
                </Button>
              )}
            </SettingRow>
          </div>
        )}
      </div>

      <div
        id="sec-general-timezone"
        data-settings-section
        className="pm-set-section pm-set-rows"
        data-help="settings-timezone"
      >
        <SectionLabel
          explain={
            <Explain title={say("What does the time zone affect?")}>
              <p>
                {say(
                  "It decides which day is “today” on Focus, what is due soon, task and milestone deadlines, the briefing, chat’s answers about your schedule, and when a daily spending limit starts again.",
                )}
              </p>
              <p>
                {say(
                  "Auto follows this computer, also when you travel. Manual keeps one zone, and the Calendar and Focus tabs say so while its clock differs from this computer’s.",
                )}
              </p>
              <p>{say("The Calendar tab always shows this computer’s time.")}</p>
            </Explain>
          }
        >
          {say("Time zone")}
        </SectionLabel>
        <SettingRow label={say("Detection")}>
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={tzMode}
              // Manual starts from the zone in force now, so choosing it changes nothing until a
              // zone is picked.
              onChange={(v) =>
                changeTz(
                  v === "manual" ? "manual" : "auto",
                  userTime?.storedZone || timeZone || deviceZone || "",
                )
              }
              options={[
                { value: "auto", label: say("Auto") },
                { value: "manual", label: sayAs("set by hand", "Manual") },
              ]}
            />
          )}
        </SettingRow>
        {tzMode === "manual" && (
          <SettingRow label={say("Zone")}>
            {(a11y) => (
              <div className="flex min-w-0 items-center gap-2">
                {/* The title keeps the zone id in reach when a long name is cut at the city. */}
                <span
                  className="min-w-0 truncate text-xs text-ink3"
                  data-testid="tz-zone-name"
                  title={timeZone || undefined}
                >
                  {timeZone ? zoneOption(timeZone).label : "—"}
                </span>
                <Button
                  // Named for what it changes, as the row's label no longer names the button; the
                  // visible word stays in the name.
                  aria-label={pickingZone ? say("Close time zone list") : say("Change time zone")}
                  aria-describedby={a11y["aria-describedby"]}
                  ref={changeZoneRef}
                  variant="tertiary"
                  size="sm"
                  className="shrink-0"
                  aria-expanded={pickingZone}
                  onClick={() => setPickingZone((open) => !open)}
                >
                  {pickingZone ? say("Close") : say("Change")}
                </Button>
              </div>
            )}
          </SettingRow>
        )}
        {tzMode === "manual" && pickingZone && (
          <div
            className="mt-2 rounded-[var(--radius-sm)] border border-border2 p-2"
            onKeyDown={(e) => {
              // Escape closes this list, not the whole Settings dialog.
              // Modal's own Escape listener skips a key that was handled, so say so as well.
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setPickingZone(false);
                changeZoneRef.current?.focus();
              }
            }}
          >
            <ZoneSearchList
              autoFocus
              onPick={(zone) => {
                changeTz("manual", zone);
                changeZoneRef.current?.focus();
              }}
            />
          </div>
        )}
        {/* The zone in force is a readout — it stays visible; only what the zone *means* folds away. */}
        <p className="mt-2 text-xs text-ink4" data-testid="tz-readout">
          {tzMode === "manual"
            ? say("Selected: {x}", { x: timeZone || "—" })
            : deviceZone && !waiting
              ? say("Following this computer: {deviceZone}", { deviceZone })
              : say("Following this computer, once it reports a time zone.")}
        </p>
        {tzMode !== "manual" && zoneNotice?.kind === "refused" && (
          <Callout tone="warning" live={false} className="mt-2" data-testid="tz-refused">
            {zoneNoticeText(zoneNotice)}
          </Callout>
        )}
        {zoneWas && (
          <div ref={zoneWasRef} className="mt-2">
            <Callout
              tone="info"
              live={false}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
              data-testid="tz-was"
            >
              <span className="min-w-0">{zoneWasText(zoneWas)}</span>
              <Button
                variant="tertiary"
                size="sm"
                className="shrink-0"
                onClick={() => changeTz("manual", zoneWas)}
              >
                {say("Keep {zoneWas}", { zoneWas })}
              </Button>
            </Callout>
          </div>
        )}
        {setTravelLocationOn && (
          <SettingRow
            label={say("Notice when this computer’s time zone is wrong for where I am")}
            description={
              locationLine ? (
                // A live region: "Checking…" and then the new answer are announced after Check again.
                <span id={locationLineId} role="status" data-testid="tz-location-status">
                  {locationLine}
                </span>
              ) : undefined
            }
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={travelLocation?.optedIn === true}
                // Unknown until the store answers (a vault that is still locked): no guess either way.
                disabled={locationBusy || travelLocation?.optedIn == null}
                onChange={(on) => {
                  setLocationBusy(true);
                  setLocationError(null);
                  setTravelLocationOn(on)
                    .catch(() =>
                      setLocationError(
                        say("PM couldn’t change this just now. Try again in a moment."),
                      ),
                    )
                    .finally(() => setLocationBusy(false));
                }}
              />
            )}
          </SettingRow>
        )}
        {offerCheckAgain && checkTravelLocationAgain && (
          // Under the line it acts on, not inside it: the line is the switch's description, and the
          // button's name has no place in that.
          <div className="mt-1">
            <Button
              variant="tertiary"
              size="sm"
              aria-describedby={locationLineId}
              // Not `disabled`: a focused button that disables itself drops keyboard focus, so it
              // stays focusable while the read runs and the press is ignored.
              aria-disabled={locationChecking || locationBusy || undefined}
              className="aria-disabled:cursor-not-allowed"
              onClick={() => {
                if (locationChecking || locationBusy) return;
                setLocationChecking(true);
                setLocationError(null);
                checkTravelLocationAgain()
                  .catch(() =>
                    setLocationError(say("PM couldn’t check just now. Try again in a moment.")),
                  )
                  .finally(() => setLocationChecking(false));
              }}
            >
              {say("Check again")}
            </Button>
          </div>
        )}
        {locationError && (
          <Callout className="mt-2" data-testid="tz-location-error">
            {locationError}
          </Callout>
        )}
        {setTravelLocationOn && (
          <SectionInfo title={say("What the location check does")}>
            <p>
              {say(
                "With the switch on, PM asks your system’s location service where this computer is, now and then while PM is open, and turns the answer into a time zone name on this computer. The position is never saved or sent anywhere by PM. Your system’s location service may ask an online service about nearby Wi-Fi networks; that is your system’s setting. Flights in your calendar count without it: those Gmail added, and “flight” events with different start and end time zones.",
              )}
            </p>
          </SectionInfo>
        )}
      </div>

      <RegionFormatSettings />

      <div
        id="sec-general-help"
        data-settings-section
        className="pm-set-section"
        data-help="settings-help-mode"
      >
        <SettingRow
          label={say("Help mode")}
          description={say(
            "Hover a highlighted area to see what it does. The ? at the top right of the window does the same.",
          )}
          emphasis="strong"
          spacing="none"
          aside={!helpIsDefault && <ResetLink onReset={() => help.setEnabled(false)} />}
        >
          {(a11y) => <Toggle {...a11y} checked={help.enabled} onChange={help.setEnabled} />}
        </SettingRow>
      </div>

      <UpdateSettings />

      <div id="sec-general-setup" data-settings-section className="pm-set-section">
        <SectionLabel>{say("Run setup again")}</SectionLabel>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 max-w-prose flex-1 text-sm text-ink3">
            {say(
              "Go through the setup steps again, or through every setting one screen at a time. What you don’t change stays as it is.",
            )}
          </p>
          <Button onClick={onRunSetup}>{say("Run setup again")}</Button>
        </div>
      </div>

      <TabResetSection
        tabName={say("General")}
        isDefault={generalIsDefault}
        onReset={resetGeneral}
        confirmBody={
          <>
            {say(
              "Restores the Focus tab (which panels it shows and where the briefing appears), where the Calendar opens, how far a swipe or ← → moves it and what its Options hide (done items, timed events and the Runway's events all show again), the Chats sidebar's folds, the chat Thinking button (back to off), the sidebar's tabs (nothing pinned or hidden, and in their original order), the Mods notice (shown in full again on a new mod's first screen), the region format (the same as this computer), help mode and alpha releases (back to off) to their defaults. Your language, your look, your time zone and the key that opens PM are left as they are.",
            )}
          </>
        }
      />
    </>
  );
}
