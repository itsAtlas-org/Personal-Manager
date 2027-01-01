// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Look: the seven looks, and what a person changes over the one they wear. Every control
// writes through the theme context, so it applies and saves as it changes.

import { useId } from "react";

import {
  LOOK_NAMES,
  MODE_WORDS,
  coordsForTimezone,
  deviceCoords,
  formatCoords,
  useTheme,
  type Corners,
  type Dots,
  type DotWeight,
  type FontChoice,
  type FontScale,
  type Motion,
} from "../../theme";
import { LookAbout, LookPicker, ModePicker, SchemePicker } from "../look/LookPicker";
import { Button, Explain, Input, SectionLabel, SegmentedControl, SettingRow, Toggle } from "../ui";
import {
  useSettingsLayout,
  writeSettingsLayout,
  type SettingsLayout,
} from "../../lib/settingsLayout";
import { ExampleFocus } from "../look/ExampleFocus";
import { radioKeys } from "../look/radioKeys";
import { ResetLink } from "./ResetControls";
import { formatClock } from "../../lib/format";
import { useSavesOn } from "../../lib/powerSaving";
import { say, sayAs } from "../../kit/lib/words";

const FONTS: ReadonlyArray<{ value: FontChoice; label: string }> = [
  { value: "theme", label: say("Look’s own") },
  { value: "serif", label: say("Serif") },
  { value: "mono", label: say("Mono") },
  { value: "system", label: say("System") },
  { value: "atkinson", label: say("Atkinson") },
];
const SIZES: ReadonlyArray<{ value: FontScale; label: string; title: string }> = [
  { value: "small", label: say("Small"), title: "90%" },
  { value: "default", label: say("Default"), title: "100%" },
  { value: "large", label: say("Large"), title: "115%" },
  { value: "xlarge", label: say("XL"), title: "130%" },
];
const CORNER_OPTIONS: ReadonlyArray<{ value: Corners; label: string }> = [
  { value: "theme", label: say("Look’s own") },
  { value: "square", label: say("Square") },
  { value: "soft", label: say("Soft") },
  { value: "round", label: say("Round") },
];
const DOT_OPTIONS: ReadonlyArray<{ value: Dots; label: string }> = [
  { value: "small", label: say("Close") },
  { value: "medium", label: say("Medium") },
  { value: "large", label: say("Wide") },
  { value: "xlarge", label: say("Wider") },
  { value: "huge", label: say("Widest") },
];
const DOT_WEIGHT_OPTIONS: ReadonlyArray<{ value: DotWeight; label: string }> = [
  { value: "fine", label: say("Fine") },
  { value: "medium", label: say("Medium") },
  { value: "big", label: say("Big") },
  { value: "huge", label: say("Huge") },
];
const MOTION_OPTIONS: ReadonlyArray<{ value: Motion; label: string }> = [
  { value: "full", label: say("Full") },
  { value: "calm", label: say("Calm") },
  { value: "off", label: say("Off") },
];

/** The device's time zone, when it is one PM can place on the map. */
function placedZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && coordsForTimezone(tz) ? ` (${tz})` : "";
  } catch {
    return "";
  }
}

export function LookSettings({ onOpenAccessibility }: { onOpenAccessibility?: () => void }) {
  const {
    system,
    mode,
    modePref,
    modeSource,
    modeCoords,
    modeNextChange,
    autoLocation,
    setAutoLocation,
    depthPref,
    setDepth,
    hasLevels,
    fontScale,
    setFontScale,
    font,
    setFont,
    corners,
    setCorners,
    dots,
    setDots,
    dotWeight,
    setDotWeight,
    motion,
    setMotion,
    ripples,
    setRipples,
    glow,
    setGlow,
    modelsVisible,
    setModelsVisible,
    appearanceIsDefault,
    resetAppearance,
  } = useTheme();
  const still = useSavesOn("motion");
  const unlit = useSavesOn("light");
  // Under the pointer light and the click ripples: why there is none, where there is none.
  const lit =
    motion !== "full"
      ? say("Shown only with Motion on Full.")
      : still || unlit
        ? say("Off for now, because PM is saving power.")
        : undefined;
  const noLevelsId = useId();
  const now = MODE_WORDS[mode];
  const detected = modePref === "auto" ? deviceCoords() : null;

  return (
    <>
      <div
        id="sec-general-appearance"
        data-settings-section
        className="pm-set-section"
        data-help="settings-appearance"
      >
        <SectionLabel
          action={
            !appearanceIsDefault && (
              <ResetLink onReset={resetAppearance} label={say("Reset appearance")} />
            )
          }
          explain={
            <Explain title={say("What is a look?")}>
              <p>
                {say(
                  "A look changes corners, type, background and movement together. Each has three colour schemes, in light and dark.",
                )}
              </p>
              <p>{say("Changes apply at once and are saved with your vault.")}</p>
            </Explain>
          }
        >
          {say("Look and colours")}
        </SectionLabel>
        <div className="set-look-room mt-4">
          <div className="set-look">
            <div className="set-look-picks min-w-0">
              <LookPicker />
              <LookAbout className="mt-3" />
              <div className="pm-set-rows mt-5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1 text-sm text-ink2">
                    {say("Colours")}
                    <Explain title={say("What do the colours change?")}>
                      <p>
                        {say(
                          "The highlight used for selection, links and focus rings, and the ground it sits on.",
                        )}
                      </p>
                    </Explain>
                  </span>
                  <SchemePicker />
                </div>
                {system === "daybook" && (
                  <>
                    <SettingRow label={say("Dot size")}>
                      {(a11y) => (
                        <SegmentedControl
                          {...a11y}
                          value={dotWeight}
                          onChange={setDotWeight}
                          options={DOT_WEIGHT_OPTIONS}
                        />
                      )}
                    </SettingRow>
                    <SettingRow label={say("Dot spacing")}>
                      {(a11y) => (
                        <SegmentedControl
                          {...a11y}
                          value={dots}
                          onChange={setDots}
                          options={DOT_OPTIONS}
                        />
                      )}
                    </SettingRow>
                  </>
                )}
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1 text-sm text-ink2">
                    {say("Light or dark")}
                    <Explain title={say("What do Computer and Sunrise do?")}>
                      <p>{say("Computer follows your computer’s own light or dark setting.")}</p>
                      <p>
                        {say(
                          "Sunrise follows sunrise and sunset where you are, so PM turns dark in the evening by itself.",
                        )}
                      </p>
                    </Explain>
                  </span>
                  <ModePicker />
                </div>
                {modePref === "system" && (
                  <p className="text-xs text-ink3">
                    {say("Following your computer’s setting: {now} now.", { now })}
                  </p>
                )}
                {modePref === "auto" && (
                  <>
                    <p className="text-xs text-ink3">
                      {modeSource === "auto" ? (
                        <>
                          {modeNextChange
                            ? mode === "dark"
                              ? say(
                                  "Sunrise and sunset: {now} now{x} · light from {modeNextChange}.",
                                  {
                                    now,
                                    x: modeCoords ? ` · ${formatCoords(modeCoords)}` : "",
                                    modeNextChange: formatClock(modeNextChange),
                                  },
                                )
                              : say(
                                  "Sunrise and sunset: {now} now{x} · dark from {modeNextChange}.",
                                  {
                                    now,
                                    x: modeCoords ? ` · ${formatCoords(modeCoords)}` : "",
                                    modeNextChange: formatClock(modeNextChange),
                                  },
                                )
                            : say("Sunrise and sunset: {now} now{x}.", {
                                now,
                                x: modeCoords ? ` · ${formatCoords(modeCoords)}` : "",
                              })}
                        </>
                      ) : (
                        <>
                          {say(
                            "PM couldn’t work out where you are, so it follows your computer’s light or dark setting for now. Enter a location below for sunrise and sunset.",
                          )}
                        </>
                      )}
                    </p>
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1 text-sm text-ink2">
                        {say("Location")}
                        <Explain title={say("How is my location used?")}>
                          <p>
                            {say(
                              "A latitude and longitude, used only to work out sunrise and sunset. Left blank, PM uses your computer’s time zone{placedZone}.",
                              { placedZone: placedZone() },
                            )}
                          </p>
                          <p>{say("Nothing about your location leaves this device.")}</p>
                        </Explain>
                      </span>
                      <div className="flex items-center gap-2">
                        <Input
                          data-dictation="off"
                          value={autoLocation}
                          onChange={(e) => setAutoLocation(e.target.value)}
                          placeholder={
                            detected
                              ? say("{detected} (detected)", { detected: formatCoords(detected) })
                              : "e.g. 51.51, -0.13"
                          }
                          aria-label={say(
                            "Location for sunrise and sunset, as latitude, longitude",
                          )}
                          className="w-48"
                        />
                        {autoLocation && (
                          <Button
                            variant="tertiary"
                            size="sm"
                            aria-label={say("Reset location")}
                            onClick={() => setAutoLocation("")}
                          >
                            {say("Reset")}
                          </Button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div className="set-look-example">
              <ExampleFocus
                label={say("An example Focus page in {name}", { name: LOOK_NAMES[system].name })}
              />
            </div>
          </div>
        </div>
      </div>

      <div id="sec-look-type" data-settings-section className="pm-set-section">
        <SectionLabel>{say("Font and size")}</SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow
            label={say("Font")}
            explain={
              <Explain title={say("What do the fonts do?")}>
                <p>
                  {say("Look’s own keeps the type the look was drawn with. The others replace it.")}
                </p>
                <p>{say("Atkinson Hyperlegible has letters that are easy to tell apart.")}</p>
              </Explain>
            }
          >
            {(a11y) => (
              <SegmentedControl {...a11y} value={font} onChange={setFont} options={FONTS} />
            )}
          </SettingRow>
          <SettingRow
            label={say("Text size")}
            explain={
              <Explain title={say("What does text size change?")}>
                <p>
                  {say(
                    "All of PM’s text and spacing together, like a browser’s zoom. It is the same setting as on the Accessibility page.",
                  )}
                </p>
              </Explain>
            }
          >
            {(a11y) => (
              <SegmentedControl
                {...a11y}
                value={fontScale}
                onChange={setFontScale}
                options={SIZES}
              />
            )}
          </SettingRow>
        </div>
      </div>

      <div id="sec-look-level" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What do Glance, Day and Everything show?")}>
              <p>
                {say(
                  "They show or hide detail. Nothing moves. Glance keeps things spare: no extra lines, slightly larger type, more room.",
                )}
              </p>
              <p>{say("Day adds the second line of detail, model notes and extra columns.")}</p>
              <p>
                {say(
                  "Everything adds token counts, what a call cost, exact times and keyboard hints.",
                )}
              </p>
            </Explain>
          }
        >
          {say("How much shows")}
        </SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow label={say("Level")}>
            {(a11y) => (
              <SegmentedControl
                {...a11y}
                aria-describedby={hasLevels ? undefined : noLevelsId}
                value={depthPref}
                onChange={setDepth}
                disabled={!hasLevels}
                options={[
                  { value: "min", label: say("Glance") },
                  { value: "standard", label: sayAs("level", "Day") },
                  { value: "power", label: say("Everything") },
                ]}
              />
            )}
          </SettingRow>
          {!hasLevels && (
            <p id={noLevelsId} className="text-xs text-ink3">
              {say(
                "Plain has no levels: size alone says what matters. Your choice comes back with another look.",
              )}
            </p>
          )}
          <SettingRow label={say("Models in the sidebar")} helpId="settings-models-footer">
            {(a11y) => <Toggle {...a11y} checked={modelsVisible} onChange={setModelsVisible} />}
          </SettingRow>
        </div>
      </div>

      <div id="sec-look-motion" data-settings-section className="pm-set-section">
        <SectionLabel>{say("Corners and motion")}</SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow label={say("Corners")}>
            {(a11y) => (
              <SegmentedControl
                {...a11y}
                value={corners}
                onChange={setCorners}
                options={CORNER_OPTIONS}
              />
            )}
          </SettingRow>
          <SettingRow
            label={say("Motion")}
            description={still ? say("Off for now, because PM is saving power.") : undefined}
            explain={
              <Explain title={say("What is Calm?")}>
                <p>{say("Full includes each look’s own small flourishes.")}</p>
                <p>
                  {say("Calm keeps only movement that says something happened. Off stops it all.")}
                </p>
                <p>{say("If your computer asks for less motion, PM always listens.")}</p>
              </Explain>
            }
          >
            {(a11y) => (
              <SegmentedControl
                {...a11y}
                value={motion}
                onChange={setMotion}
                options={MOTION_OPTIONS}
              />
            )}
          </SettingRow>
          <SettingRow
            label={say("Pointer light")}
            description={lit}
            explain={
              <Explain title={say("What is the pointer light?")}>
                <p>
                  {say(
                    "A soft light that follows the pointer over cards and lists. It is drawn anew each time the pointer moves, so on an older computer PM can feel quicker without it. Plain has no light.",
                  )}
                </p>
              </Explain>
            }
          >
            {(a11y) => (
              <Toggle {...a11y} checked={glow} onChange={setGlow} disabled={motion !== "full"} />
            )}
          </SettingRow>
          <SettingRow
            label={say("Click ripples")}
            description={lit}
            explain={
              <Explain title={say("What are click ripples?")}>
                <p>
                  {say(
                    "The small mark a click leaves where you pressed. Each look draws its own. The soft light that follows the pointer has a switch of its own, Pointer light.",
                  )}
                </p>
              </Explain>
            }
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={ripples}
                onChange={setRipples}
                disabled={motion !== "full"}
              />
            )}
          </SettingRow>
          {onOpenAccessibility && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-ink3">
                {say("Contrast, button size and colour-blind colours")}
              </span>
              <Button variant="tertiary" size="sm" onClick={onOpenAccessibility}>
                {say("Open Accessibility")}
              </Button>
            </div>
          )}
        </div>
      </div>

      <div id="sec-look-settings" data-settings-section className="pm-set-section">
        <SectionLabel>{say("Settings layout")}</SectionLabel>
        <SettingsLayoutPicker />
      </div>
    </>
  );
}

const LAYOUTS: { id: SettingsLayout; name: string; line: string }[] = [
  {
    id: "beside",
    name: say("Side by side"),
    line: say("Pick a section and it opens on the right."),
  },
  { id: "board", name: say("Board"), line: say("Every section of a page at once, as panels.") },
];

/** How Settings itself shows a page, each way as a small drawing of it. */
function SettingsLayoutPicker() {
  const layout = useSettingsLayout();
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-label={say("Settings layout")}
      onKeyDown={radioKeys(
        LAYOUTS.map((l) => l.id),
        layout,
        writeSettingsLayout,
      )}
      className="mt-4 grid max-w-2xl gap-3 min-[40rem]:grid-cols-2"
    >
      {LAYOUTS.map((l) => {
        const on = l.id === layout;
        return (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={l.name}
            aria-describedby={`${id}-${l.id}`}
            tabIndex={on ? 0 : -1}
            onClick={() => writeSettingsLayout(l.id)}
            className="setup-choice flex flex-col gap-3 p-3 text-left text-sm"
          >
            <span aria-hidden className="set-drawing" data-layout={l.id}>
              {Array.from({ length: l.id === "board" ? 7 : 6 }, (_, i) => (
                <i key={i} />
              ))}
            </span>
            <span className="px-1">
              <span className="flex items-center justify-between font-medium text-ink">
                {l.name}
                <span aria-hidden className={on ? "text-accent-text" : "invisible"}>
                  ✓
                </span>
              </span>
              <span id={`${id}-${l.id}`} className="block text-xs text-ink3">
                {l.line}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
