// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useId, useRef, useState } from "react";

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
  SWIPE_DAYS_MAX,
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
import { useModsNoticeFolded } from "../../lib/useModsNoticeFolded";
import { OpenAnywhereSettings } from "./OpenAnywhereSettings";
import { TrayIconRow } from "./TrayIconRow";
import { navPlacementIsDefault, resetNavPlacement, useNavPlacement } from "../../lib/nav";
import {
  ACCENTS,
  accentName,
  coordsForTimezone,
  deviceCoords,
  EIGENGRAU,
  formatCoords,
  MONO_ACCENT,
  useDeviceZone,
  useOptionalUserTime,
  useTheme,
} from "../../theme";
import {
  Button,
  Callout,
  Input,
  SectionInfo,
  SectionLabel,
  SegmentedControl,
  Select,
  SettingRow,
  Toggle,
} from "../ui";
import { ResetLink, TabResetSection } from "./ResetControls";
import { ZoneSearchList } from "../calendar/ZoneSearchList";
import { zoneOption } from "../../lib/zoneLabel";

/** The General Settings tab: appearance (system/mode/accent/depth/location), time zone, and
 *  help mode. Everything here already persists immediately — theme axes through the theme context,
 *  the time zone on change — so there is nothing to batch. Errors surface inline. */
export function GeneralSettings() {
  const {
    system,
    setSystem,
    mode,
    modePref,
    setModePref,
    modeSource,
    modeCoords,
    modeNextChange,
    autoLocation,
    setAutoLocation,
    depth,
    setDepth,
    accent,
    setAccent,
    fontScale,
    setFontScale,
    modelsVisible,
    setModelsVisible,
    appearanceIsDefault,
    resetAppearance,
  } = useTheme();
  const help = useHelp();
  // Where the Calendar tab opens. Stored as a mode string; surfaced as a plain on/off because
  // "today" is the default and "where I left it" is the opt-in.
  const [openOnLast, setOpenOnLast] = useState(() => readOpenOn() === "last");
  // How far a sideways swipe moves the day grids. Seeded once: this is its only writer, and the grids
  // read the pref at each swipe (`swipeDays`), so nothing needs telling when it changes.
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
  // Forgotten only once the line has been on screen: the time zone sits below Appearance, so opening
  // General for something else mustn't use it up unseen. A webview with no IntersectionObserver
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
      ? "Checking…"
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
  // The whole tab, minus the deliberately-excluded time zone (device-derived, not a preference).
  const generalIsDefault =
    appearanceIsDefault &&
    focusIsDefault &&
    calendarIsDefault &&
    chatSectionsDefault &&
    sidebarIsDefault &&
    !modsNotice.folded &&
    helpIsDefault;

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
    resetAppearance();
    resetFocus();
    resetCalendar();
    resetChatSections(); // the Chats-tab sidebar folds, back to density-derived
    resetShowThinking(); // the chat Thinking toggle, back to off
    setChatSectionsDefault(true);
    resetNavPlacement(); // every tab back where it ships: nothing pinned, hidden or moved
    help.setEnabled(false);
    void modsNotice.showAgain(); // the Mods notice, back on a new mod's first screen
    // Time zone is intentionally left alone — it's derived from the device, not a taste preference.
  }

  return (
    <>
      {error && <Callout className="mt-4">{error}</Callout>}

      <div
        id="sec-general-appearance"
        data-settings-section
        className="mt-5 border-t border-border pt-4"
        data-help="settings-appearance"
      >
        <SectionLabel
          action={
            !appearanceIsDefault && <ResetLink onReset={resetAppearance} label="Reset appearance" />
          }
        >
          Appearance
        </SectionLabel>
        <SettingRow label="System">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={system}
              onChange={setSystem}
              options={[
                {
                  value: "editorial",
                  label: "Editorial",
                  title: "Editorial — serif headings, warm paper tones",
                },
                {
                  value: "slate",
                  label: "Slate",
                  title: "Slate — clean sans, cool neutrals (default)",
                },
                {
                  value: "terminal",
                  label: "Terminal",
                  title: "Terminal — monospace, high contrast",
                },
              ]}
            />
          )}
        </SettingRow>
        <SettingRow label="Mode">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={modePref}
              onChange={setModePref}
              options={[
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
                {
                  value: "system",
                  label: "System",
                  title: "Follow your device's light/dark setting",
                },
                {
                  value: "auto",
                  label: "Auto",
                  title: "Follow sunrise and sunset at your location",
                },
              ]}
            />
          )}
        </SettingRow>
        {modePref === "system" && (
          <p className="mt-1.5 text-xs text-ink4">
            Following your device's light/dark setting — currently{" "}
            {mode === "dark" ? "dark" : "light"}.
          </p>
        )}
        {modePref === "auto" && (
          <>
            <p className="mt-1.5 text-xs text-ink4">
              {modeSource === "auto" ? (
                <>
                  Follows sunrise &amp; sunset — currently {mode === "dark" ? "dark" : "light"}
                  {modeCoords ? ` · ${formatCoords(modeCoords)}` : ""}
                  {modeNextChange
                    ? ` · switches to ${mode === "dark" ? "light" : "dark"} at ${modeNextChange.toLocaleTimeString(
                        [],
                        { hour: "2-digit", minute: "2-digit" },
                      )}`
                    : ""}
                  .
                </>
              ) : (
                <>
                  Couldn't determine your location, so it's following your device's light/dark
                  setting for now. Enter a location below for sunrise &amp; sunset.
                </>
              )}
            </p>
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className="text-sm text-ink2">Location</span>
              <div className="flex items-center gap-2">
                <Input
                  value={autoLocation}
                  onChange={(e) => setAutoLocation(e.target.value)}
                  placeholder={
                    deviceCoords()
                      ? `${formatCoords(deviceCoords()!)} (detected)`
                      : "e.g. 51.51, -0.13"
                  }
                  aria-label="Location for sunrise and sunset, as latitude, longitude"
                  className="w-44"
                />
                {autoLocation && (
                  <button
                    type="button"
                    className="text-xs text-ink4 transition hover:text-ink"
                    onClick={() => setAutoLocation("")}
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          </>
        )}
        <SettingRow label="Depth">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={depth}
              onChange={setDepth}
              options={[
                { value: "min", label: "Min" },
                { value: "standard", label: "Standard" },
                { value: "power", label: "Power" },
              ]}
            />
          )}
        </SettingRow>
        <SettingRow label="Accent">
          {(a11y) => (
            <div {...a11y} role="group" className="flex items-center gap-1.5">
              {ACCENTS[system].map((hex) => {
                const isMono = hex === MONO_ACCENT;
                const name = accentName(hex);
                return (
                  <button
                    key={hex}
                    type="button"
                    aria-label={isMono ? "Monochrome (Eigengrau)" : `Accent: ${name}`}
                    title={isMono ? "Monochrome — Eigengrau base, white text & accents" : name}
                    onClick={() => setAccent(hex)}
                    style={{
                      background: isMono ? EIGENGRAU : hex,
                      // The Eigengrau swatch is near-black; a white rim makes it legible and
                      // signals the "white accents" treatment.
                      border: isMono ? "1px solid rgba(255,255,255,0.55)" : undefined,
                    }}
                    className={`relative h-5 w-5 rounded-full transition before:absolute before:-inset-[2px] before:content-[''] ${
                      accent === hex
                        ? "ring-2 ring-ink ring-offset-2 ring-offset-[var(--surface)]"
                        : ""
                    }`}
                  />
                );
              })}
            </div>
          )}
        </SettingRow>
        {/* Text size — mirrored from the Accessibility tab (one setter). A mainstream comfort control,
            not only an accessibility need, so it's surfaced here too. */}
        <SettingRow label="Text size">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={fontScale}
              onChange={setFontScale}
              options={[
                { value: "small", label: "Small", title: "90%" },
                { value: "default", label: "Default", title: "100%" },
                { value: "large", label: "Large", title: "115%" },
                { value: "xlarge", label: "XL", title: "130%" },
              ]}
            />
          )}
        </SettingRow>
        {/* The tabs are pinned, hidden and moved where they are, from a right-click or a hold in
            the sidebar (one control, one home), so this row holds only the way back. The
            description says where the controls went: without it, the Review & Teach and Map
            switches that used to sit here would simply have vanished. The button stays when there
            is nothing to undo, disabled, so the row still says it exists. */}
        <SettingRow
          label="Sidebar tabs"
          helpId="settings-sidebar-placement"
          description="Right-click a tab in the sidebar to pin it to the top or hide it, or hold it for a second and drag it to a new place. With a tab pinned, a drag above the dashed line pins one and below it unpins."
        >
          {(a11y) => (
            <Button
              size="sm"
              aria-describedby={a11y["aria-describedby"]}
              disabled={sidebarIsDefault}
              onClick={resetNavPlacement}
              className="shrink-0"
            >
              Reset sidebar placement
            </Button>
          )}
        </SettingRow>
        <SettingRow label="Calendar opens where you left it" helpId="settings-calendar-open-on">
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
          label="A sideways swipe moves the calendar"
          helpId="settings-calendar-swipe-days"
        >
          {(a11y) => (
            <Select
              {...a11y}
              value={String(swipe)}
              onChange={(e) => {
                const raw = e.currentTarget.value;
                const next: SwipeDays = raw === "view" ? "view" : Number(raw);
                setSwipe(next);
                writeSwipeDays(next);
              }}
            >
              {Array.from({ length: SWIPE_DAYS_MAX - SWIPE_DAYS_MIN + 1 }, (_, i) => {
                const n = SWIPE_DAYS_MIN + i;
                return (
                  <option key={n} value={n}>
                    {n === 1 ? "1 day" : `${n} days`}
                  </option>
                );
              })}
              <option value="view">All the days on screen</option>
            </Select>
          )}
        </SettingRow>
        <SettingRow label="Models in use" helpId="settings-models-footer">
          {(a11y) => <Toggle {...a11y} checked={modelsVisible} onChange={setModelsVisible} />}
        </SettingRow>
        {/* Appearance's explanation folds into this one disclosure at the foot. The auto-mode status
            line and its "couldn't find your location" fallback stay inline above: they're a readout
            and a gating hint, not explanation.

            It covers the five controls with no explanation anywhere else — System, Mode, Depth,
            Accent, Text size — and deliberately stops there. The sidebar tabs row already carries
            its own help-mode entry in lib/help.ts (`settings-sidebar-placement`), and repeating
            that here would be a second copy to keep in step. Depth is the reason this was worth writing
            at all: it's the only control in the section with neither an option tooltip nor a word
            of prose. */}
        <SectionInfo title="What these settings do">
          <p>Everything here applies instantly and is remembered on this device.</p>
          <p>
            <strong>System</strong> is the overall look: Editorial has serif headings and warm paper
            tones, Slate is a clean sans on cool neutrals, Terminal is monospace and high contrast.
            It also decides which accent colours you can pick from.
          </p>
          <p>
            <strong>Mode</strong> is light or dark. System follows your device's setting; Auto
            follows sunrise and sunset where you are, so PM goes dark in the evening on its own.
          </p>
          <p>
            <strong>Depth</strong> controls how much detail PM shows — it reveals and hides
            information, it never rearranges the screen. Min keeps things spare: no meta lines,
            slightly larger type, more breathing room. Standard adds the secondary detail — meta
            lines, model footers, extra columns. Power adds the numbers you'd want if you're keeping
            an eye on the machinery: token counts, what a call cost, exact timestamps and elapsed
            times, and keyboard hints.
          </p>
          <p>
            <strong>Accent</strong> is the highlight colour used for selection, links and focus
            rings. The near-black swatch is Monochrome — it drops colour altogether and uses white
            for accents instead.
          </p>
          <p>
            <strong>Text size</strong> scales the whole interface's type. It's the same control as
            the one on the Accessibility tab, so changing it in either place changes both.
          </p>
          {modePref === "auto" && (
            <p>
              Location is a latitude, longitude pair. Blank uses your device's timezone
              {(() => {
                try {
                  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
                  return tz && coordsForTimezone(tz) ? ` (${tz})` : "";
                } catch {
                  return "";
                }
              })()}
              . Nothing about your location leaves this device.
            </p>
          )}
        </SectionInfo>
      </div>

      <div
        id="sec-general-focus"
        data-settings-section
        className="mt-5 border-t border-border pt-4"
      >
        <SectionLabel
          action={!focusIsDefault && <ResetLink onReset={resetFocus} label="Reset Focus" />}
        >
          Focus
        </SectionLabel>
        <SettingRow label="Show today’s briefing in the sidebar" helpId="settings-briefing-sidebar">
          {(a11y) => (
            <Toggle {...a11y} checked={briefingSidebar} onChange={changeBriefingSidebar} />
          )}
        </SettingRow>
        <SettingRow label="Floating briefing" helpId="settings-briefing-window">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={briefingFloat}
              onChange={changeBriefingFloat}
              options={[
                { value: "off", label: "Off" },
                { value: "inApp", label: "Inside PM", title: "A panel inside PM's own window" },
                {
                  value: "onTop",
                  label: "Always on top",
                  title: "A separate window that floats over other apps",
                },
              ]}
            />
          )}
        </SettingRow>
        <TrayIconRow helpId="settings-tray-icon" />
        <SectionInfo helpId="settings-focus">
          <p>
            The Focus tab&rsquo;s own layout, Upcoming and panel controls live on the tab itself,
            beside the thing they change — nothing here mirrors them. What this section covers is
            where the briefing shows up <em>outside</em> that tab. &ldquo;Reset Focus&rdquo; puts
            all of it back, the tab&rsquo;s controls included.
          </p>
        </SectionInfo>
      </div>

      <OpenAnywhereSettings />

      <div
        id="sec-general-timezone"
        data-settings-section
        className="mt-5 border-t border-border pt-4"
        data-help="settings-timezone"
      >
        <SectionLabel>Time zone</SectionLabel>
        <SettingRow label="Detection">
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
                { value: "auto", label: "Auto" },
                { value: "manual", label: "Manual" },
              ]}
            />
          )}
        </SettingRow>
        {tzMode === "manual" && (
          <SettingRow label="Zone">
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
                  aria-label={pickingZone ? "Close time zone list" : "Change time zone"}
                  aria-describedby={a11y["aria-describedby"]}
                  ref={changeZoneRef}
                  variant="tertiary"
                  size="sm"
                  className="shrink-0"
                  aria-expanded={pickingZone}
                  onClick={() => setPickingZone((open) => !open)}
                >
                  {pickingZone ? "Close" : "Change"}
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
            ? `Selected: ${timeZone || "—"}`
            : deviceZone && !waiting
              ? `Following this computer: ${deviceZone}`
              : "Following this computer, once it reports a time zone."}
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
                Keep {zoneWas}
              </Button>
            </Callout>
          </div>
        )}
        {setTravelLocationOn && (
          <SettingRow
            label="Notice when this computer’s time zone is wrong for where I am"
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
                      setLocationError("PM couldn’t change this just now. Try again in a moment."),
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
                    setLocationError("PM couldn’t check just now. Try again in a moment."),
                  )
                  .finally(() => setLocationChecking(false));
              }}
            >
              Check again
            </Button>
          </div>
        )}
        {locationError && (
          <Callout className="mt-2" data-testid="tz-location-error">
            {locationError}
          </Callout>
        )}
        {setTravelLocationOn && (
          <SectionInfo title="What the location check does">
            <p>
              With the switch on, PM asks your system&rsquo;s location service where this computer
              is, now and then while PM is open, and turns the answer into a time zone name on this
              computer. The position is never saved or sent anywhere by PM. Your system&rsquo;s
              location service may ask an online service about nearby Wi-Fi networks; that is your
              system&rsquo;s setting. Flights in your calendar count without it: those Gmail added,
              and &ldquo;flight&rdquo; events with different start and end time zones.
            </p>
          </SectionInfo>
        )}
        <SectionInfo title="What the time zone affects">
          <p>
            Sets which day is “today” on Focus, what is “due soon”, task and milestone deadlines,
            the briefing, chat&rsquo;s answers about your schedule, and when a daily spending limit
            starts again. The Calendar tab always shows this computer&rsquo;s time. Auto follows
            this computer, including when you travel; Manual keeps one zone, and the Calendar and
            Focus tabs say so while its clock differs from this computer&rsquo;s.
          </p>
        </SectionInfo>
      </div>

      {modsNotice.folded && (
        <div className="mt-4 border-t border-border pt-4">
          <SettingRow
            label="Mods notice"
            helpId="settings-mods-notice"
            description="You chose not to see the whole Mods notice again, so it is folded to one line on a new mod's first screen."
            spacing="none"
          >
            {(a11y) => (
              <Button
                size="sm"
                aria-describedby={a11y["aria-describedby"]}
                onClick={() => void modsNotice.showAgain()}
                className="shrink-0"
              >
                Show it again
              </Button>
            )}
          </SettingRow>
        </div>
      )}

      <div
        id="sec-general-help"
        data-settings-section
        className="mt-4 border-t border-border pt-4"
        data-help="settings-help-mode"
      >
        <SettingRow
          label="Help mode"
          emphasis="strong"
          spacing="none"
          aside={!helpIsDefault && <ResetLink onReset={() => help.setEnabled(false)} />}
        >
          {(a11y) => <Toggle {...a11y} checked={help.enabled} onChange={help.setEnabled} />}
        </SettingRow>
        <SectionInfo title="What is help mode?">
          <p>
            When on, hovering any highlighted section shows a short explanation of what it does.
          </p>
        </SectionInfo>
      </div>

      <TabResetSection
        tabName="General"
        isDefault={generalIsDefault}
        onReset={resetGeneral}
        confirmBody={
          <>
            Restores appearance (System, Mode, Accent, Depth, Location), the Focus tab (which panels
            it shows and where the briefing appears), where the Calendar opens, how far a swipe
            moves it and what its Options hide (done items, timed events and the Runway's events all
            show again), the Chats sidebar's folds, the chat Thinking button (back to off), the
            sidebar's tabs (nothing pinned or hidden, and in their original order), the Mods notice
            (shown in full again on a new mod's first screen), and help mode to their defaults. Your
            time zone and the key that opens PM are left as they are.
          </>
        }
      />
    </>
  );
}
