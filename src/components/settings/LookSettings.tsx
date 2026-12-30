// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Look: the seven looks, and what a person changes over the one they wear. Every control
// writes through the theme context, so it applies and saves as it changes.

import { useId } from "react";

import {
  LOOK_NAMES,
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

const FONTS: ReadonlyArray<{ value: FontChoice; label: string }> = [
  { value: "theme", label: "Look’s own" },
  { value: "serif", label: "Serif" },
  { value: "mono", label: "Mono" },
  { value: "system", label: "System" },
  { value: "atkinson", label: "Atkinson" },
];
const SIZES: ReadonlyArray<{ value: FontScale; label: string; title: string }> = [
  { value: "small", label: "Small", title: "90%" },
  { value: "default", label: "Default", title: "100%" },
  { value: "large", label: "Large", title: "115%" },
  { value: "xlarge", label: "XL", title: "130%" },
];
const CORNER_OPTIONS: ReadonlyArray<{ value: Corners; label: string }> = [
  { value: "theme", label: "Look’s own" },
  { value: "square", label: "Square" },
  { value: "soft", label: "Soft" },
  { value: "round", label: "Round" },
];
const DOT_OPTIONS: ReadonlyArray<{ value: Dots; label: string }> = [
  { value: "small", label: "Close" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Wide" },
  { value: "xlarge", label: "Wider" },
  { value: "huge", label: "Widest" },
];
const DOT_WEIGHT_OPTIONS: ReadonlyArray<{ value: DotWeight; label: string }> = [
  { value: "fine", label: "Fine" },
  { value: "medium", label: "Medium" },
  { value: "big", label: "Big" },
  { value: "huge", label: "Huge" },
];
const MOTION_OPTIONS: ReadonlyArray<{ value: Motion; label: string }> = [
  { value: "full", label: "Full" },
  { value: "calm", label: "Calm" },
  { value: "off", label: "Off" },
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
    modelsVisible,
    setModelsVisible,
    appearanceIsDefault,
    resetAppearance,
  } = useTheme();
  const noLevelsId = useId();
  const now = mode === "dark" ? "dark" : "light";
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
            !appearanceIsDefault && <ResetLink onReset={resetAppearance} label="Reset appearance" />
          }
          explain={
            <Explain title="What is a look?">
              <p>
                A look changes corners, type, background and movement together. Each has three
                colour schemes, in light and dark.
              </p>
              <p>Changes apply at once and are saved with your vault.</p>
            </Explain>
          }
        >
          Look and colours
        </SectionLabel>
        <div className="set-look-room mt-4">
          <div className="set-look">
            <div className="set-look-picks min-w-0">
              <LookPicker />
              <LookAbout className="mt-3" />
              <div className="pm-set-rows mt-5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1 text-sm text-ink2">
                    Colours
                    <Explain title="What do the colours change?">
                      <p>
                        The highlight used for selection, links and focus rings, and the ground it
                        sits on.
                      </p>
                    </Explain>
                  </span>
                  <SchemePicker />
                </div>
                {system === "daybook" && (
                  <>
                    <SettingRow label="Dot size">
                      {(a11y) => (
                        <SegmentedControl
                          {...a11y}
                          value={dotWeight}
                          onChange={setDotWeight}
                          options={DOT_WEIGHT_OPTIONS}
                        />
                      )}
                    </SettingRow>
                    <SettingRow label="Dot spacing">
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
                    Light or dark
                    <Explain title="What do Computer and Sunrise do?">
                      <p>Computer follows your computer’s own light or dark setting.</p>
                      <p>
                        Sunrise follows sunrise and sunset where you are, so PM turns dark in the
                        evening by itself.
                      </p>
                    </Explain>
                  </span>
                  <ModePicker />
                </div>
                {modePref === "system" && (
                  <p className="text-xs text-ink3">Following your computer’s setting: {now} now.</p>
                )}
                {modePref === "auto" && (
                  <>
                    <p className="text-xs text-ink3">
                      {modeSource === "auto" ? (
                        <>
                          Sunrise and sunset: {now} now
                          {modeCoords ? ` · ${formatCoords(modeCoords)}` : ""}
                          {modeNextChange
                            ? ` · ${mode === "dark" ? "light" : "dark"} from ${modeNextChange.toLocaleTimeString(
                                [],
                                { hour: "2-digit", minute: "2-digit" },
                              )}`
                            : ""}
                          .
                        </>
                      ) : (
                        <>
                          PM couldn’t work out where you are, so it follows your computer’s light or
                          dark setting for now. Enter a location below for sunrise and sunset.
                        </>
                      )}
                    </p>
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1 text-sm text-ink2">
                        Location
                        <Explain title="How is my location used?">
                          <p>
                            A latitude and longitude, used only to work out sunrise and sunset. Left
                            blank, PM uses your computer’s time zone{placedZone()}.
                          </p>
                          <p>Nothing about your location leaves this device.</p>
                        </Explain>
                      </span>
                      <div className="flex items-center gap-2">
                        <Input
                          data-dictation="off"
                          value={autoLocation}
                          onChange={(e) => setAutoLocation(e.target.value)}
                          placeholder={
                            detected ? `${formatCoords(detected)} (detected)` : "e.g. 51.51, -0.13"
                          }
                          aria-label="Location for sunrise and sunset, as latitude, longitude"
                          className="w-48"
                        />
                        {autoLocation && (
                          <Button
                            variant="tertiary"
                            size="sm"
                            aria-label="Reset location"
                            onClick={() => setAutoLocation("")}
                          >
                            Reset
                          </Button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div className="set-look-example">
              <ExampleFocus label={`An example Focus page in ${LOOK_NAMES[system].name}`} />
            </div>
          </div>
        </div>
      </div>

      <div id="sec-look-type" data-settings-section className="pm-set-section">
        <SectionLabel>Font and size</SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow
            label="Font"
            explain={
              <Explain title="What do the fonts do?">
                <p>Look’s own keeps the type the look was drawn with. The others replace it.</p>
                <p>Atkinson Hyperlegible has letters that are easy to tell apart.</p>
              </Explain>
            }
          >
            {(a11y) => (
              <SegmentedControl {...a11y} value={font} onChange={setFont} options={FONTS} />
            )}
          </SettingRow>
          <SettingRow
            label="Text size"
            explain={
              <Explain title="What does text size change?">
                <p>
                  All of PM’s text and spacing together, like a browser’s zoom. It is the same
                  setting as on the Accessibility page.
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
            <Explain title="What do Glance, Day and Everything show?">
              <p>
                They show or hide detail. Nothing moves. Glance keeps things spare: no extra lines,
                slightly larger type, more room.
              </p>
              <p>Day adds the second line of detail, model notes and extra columns.</p>
              <p>Everything adds token counts, what a call cost, exact times and keyboard hints.</p>
            </Explain>
          }
        >
          How much shows
        </SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow label="Level">
            {(a11y) => (
              <SegmentedControl
                {...a11y}
                aria-describedby={hasLevels ? undefined : noLevelsId}
                value={depthPref}
                onChange={setDepth}
                disabled={!hasLevels}
                options={[
                  { value: "min", label: "Glance" },
                  { value: "standard", label: "Day" },
                  { value: "power", label: "Everything" },
                ]}
              />
            )}
          </SettingRow>
          {!hasLevels && (
            <p id={noLevelsId} className="text-xs text-ink3">
              Plain has no levels: size alone says what matters. Your choice comes back with another
              look.
            </p>
          )}
          <SettingRow label="Models in use" helpId="settings-models-footer">
            {(a11y) => <Toggle {...a11y} checked={modelsVisible} onChange={setModelsVisible} />}
          </SettingRow>
        </div>
      </div>

      <div id="sec-look-motion" data-settings-section className="pm-set-section">
        <SectionLabel>Corners and motion</SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow label="Corners">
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
            label="Motion"
            explain={
              <Explain title="What is Calm?">
                <p>Full includes each look’s own small flourishes.</p>
                <p>Calm keeps only movement that says something happened. Off stops it all.</p>
                <p>If your computer asks for less motion, PM always listens.</p>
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
            label="Click ripples"
            description={motion === "full" ? undefined : "Shown only with Motion on Full."}
            explain={
              <Explain title="What are click ripples?">
                <p>
                  The small mark a click leaves where you pressed. Each look draws its own. The soft
                  light that follows the pointer is not part of this.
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
                Contrast, button size and colour-blind colours
              </span>
              <Button variant="tertiary" size="sm" onClick={onOpenAccessibility}>
                Open Accessibility
              </Button>
            </div>
          )}
        </div>
      </div>

      <div id="sec-look-settings" data-settings-section className="pm-set-section">
        <SectionLabel>Settings layout</SectionLabel>
        <SettingsLayoutPicker />
      </div>
    </>
  );
}

const LAYOUTS: { id: SettingsLayout; name: string; line: string }[] = [
  { id: "beside", name: "Side by side", line: "Pick a section and it opens on the right." },
  { id: "board", name: "Board", line: "Every section of a page at once, as panels." },
];

/** How Settings itself shows a page, each way as a small drawing of it. */
function SettingsLayoutPicker() {
  const layout = useSettingsLayout();
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-label="Settings layout"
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
