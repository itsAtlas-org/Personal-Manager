// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Accessibility settings tab. Axes that change how PM presents itself — text size, contrast,
// density / touch-target size, motion, a legible font, and a colour-blind-safe palette — persisted
// with the rest of the theme (so they travel with the vault) and applied instantly. This tab covers
// the full accessibility epic (#502).
//
// Contrast and density each briefly offered a below-baseline level ("Legacy" / "Compact") holding
// PM's original ramps and sizing, so the epic wouldn't change an existing install's look under it.
// Both are withdrawn: they were a sub-AA default nobody was choosing on purpose, and keeping them on
// the picker only invited someone to pick one. Everyone lands on AA / Standard (see ThemeContext for
// how a stored value migrates), and the copy below no longer mentions the levels that are gone.

import {
  Explain,
  SectionLabel,
  SegmentedControl,
  SettingRow,
  STATUS_LABEL,
  StatusBadge,
  Toggle,
} from "../ui";
import { SourceDot } from "../calendar/parts/SourceDot";
import { useSavesOn } from "../../lib/powerSaving";
import type { ProjectStatus } from "../../lib/types";
import {
  sourceColors,
  sourceShapeIndex,
  useTheme,
  type FontScale,
  type Density,
  type Contrast,
} from "../../theme";
import {
  resetKeyboardPrefs,
  useCharacterShortcuts,
  writeCharacterShortcuts,
} from "../../lib/keyboardPrefs";
import { ResetLink, TabResetSection } from "./ResetControls";
import { say, sayAs } from "../../kit/lib/words";

// The Text-size steps. Kept here (and mirrored in LookSettings) rather
// than exported, so this component file exports only its component (react-refresh hygiene).
const FONT_SIZE_OPTIONS: ReadonlyArray<{ value: FontScale; label: string; title: string }> = [
  { value: "small", label: say("Small"), title: "90%" },
  { value: "default", label: say("Default"), title: "100%" },
  { value: "large", label: say("Large"), title: "115%" },
  { value: "xlarge", label: say("XL"), title: "130%" },
];

const DENSITY_OPTIONS: ReadonlyArray<{ value: Density; label: string; title: string }> = [
  { value: "standard", label: say("Standard"), title: say("24px touch targets (WCAG 2.5.8)") },
  {
    value: "comfortable",
    label: sayAs("target size", "Comfortable"),
    title: say("Larger, 44px targets for lower precision"),
  },
];

const CONTRAST_OPTIONS: ReadonlyArray<{ value: Contrast; label: string; title: string }> = [
  { value: "aa", label: say("AA"), title: say("Meets WCAG 1.4.3 (4.5:1 body text)") },
  { value: "high", label: say("High"), title: say("AAA — 7:1 body text, firmer borders") },
];

const STATUSES = Object.keys(STATUS_LABEL) as ProjectStatus[];
const CALENDARS = [say("Home"), say("Work"), say("Family"), say("Sports")];

/** The colours the palette changes, as they are now: what to look at when it is switched. */
function ColourSample() {
  const { system, accent, colorblind } = useTheme();
  const colours = sourceColors(CALENDARS, system, accent, colorblind);
  const shapes = sourceShapeIndex(CALENDARS);
  return (
    <div className="mt-3 text-sm" data-testid="colour-sample">
      <p className="text-xs text-ink3">
        {colorblind
          ? say("Now in the palette, and each calendar has a shape of its own too:")
          : say("These are the colours it changes, in all of PM:")}
      </p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
        {STATUSES.map((status) => (
          <StatusBadge key={status} status={status} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5 text-ink3">
        {CALENDARS.map((name) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <SourceDot color={colours.get(name) ?? ""} shapeIndex={shapes.get(name)} />
            {name}
          </span>
        ))}
      </div>
    </div>
  );
}

export function AccessibilitySettings() {
  const {
    fontScale,
    setFontScale,
    density,
    setDensity,
    motion,
    setMotion,
    legibleFont,
    setLegibleFont,
    colorblind,
    setColorblind,
    contrast,
    setContrast,
    accessibilityIsDefault,
    resetAccessibility,
  } = useTheme();
  const still = useSavesOn("motion");
  // Per device, in localStorage rather than the theme: it is read at the key press, not applied to
  // the document.
  const characterShortcuts = useCharacterShortcuts();

  return (
    <>
      <div id="sec-a11y-text" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What does text size change?")} helpId="settings-a11y-text">
              <p>
                {say(
                  "All of PM’s text and spacing together, like a browser’s zoom. It is the same setting as on the Look page.",
                )}
              </p>
              <p>{say("At very large sizes a few places may not yet fit neatly.")}</p>
            </Explain>
          }

          action={fontScale !== "default" && <ResetLink onReset={() => setFontScale("default")} />}
        >
          {say("Text size")}
        </SectionLabel>
        <SettingRow label={say("Size")}>
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={fontScale}
              onChange={setFontScale}
              options={FONT_SIZE_OPTIONS}
            />
          )}
        </SettingRow>
      </div>

      <div id="sec-a11y-contrast" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What does High contrast do?")} helpId="settings-a11y-contrast">
              <p>{say("AA is the standard: body text stands out at least 4.5 to 1.")}</p>
              <p>
                {say(
                  "High goes to 7 to 1 and firms up the faintest text and the edges. Good in a bright room or on a dim screen.",
                )}
              </p>
            </Explain>
          }
          action={contrast !== "aa" && <ResetLink onReset={() => setContrast("aa")} />}
        >
          {say("Contrast")}
        </SectionLabel>
        <SettingRow label={say("Text & edge contrast")}>
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={contrast}
              onChange={setContrast}
              options={CONTRAST_OPTIONS}
            />
          )}
        </SettingRow>
      </div>

      <div id="sec-a11y-density" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What is density?")} helpId="settings-a11y-density">
              <p>{say("How big buttons and other targets are.")}</p>
              <p>
                {say(
                  "Standard meets the recommended 24px minimum. Comfortable makes them 44px, which helps if precise clicking is hard, or on a touchscreen.",
                )}
              </p>
            </Explain>
          }

          action={density !== "standard" && <ResetLink onReset={() => setDensity("standard")} />}
        >
          {say("Controls & touch targets")}
        </SectionLabel>
        <SettingRow label={say("Density")}>
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={density}
              onChange={setDensity}
              options={DENSITY_OPTIONS}
            />
          )}
        </SettingRow>
      </div>

      <div id="sec-a11y-motion" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What do the motion choices do?")} helpId="settings-a11y-motion">
              <p>
                {say(
                  "Full includes each look’s own small flourishes. Calm keeps only movement that says something happened. Off stops it all.",
                )}
              </p>
              <p>
                {say(
                  "If your computer asks for less motion, PM always listens. It is the same setting as on the Look page.",
                )}
              </p>
            </Explain>
          }
          action={motion !== "full" && <ResetLink onReset={() => setMotion("full")} />}
        >
          {say("Motion")}
        </SectionLabel>
        <SettingRow
          label={say("Animations")}
          description={still ? say("Off for now, because PM is saving power.") : undefined}
        >
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={motion}
              onChange={setMotion}
              options={[
                { value: "full", label: say("Full") },
                { value: "calm", label: say("Calm") },
                { value: "off", label: say("Off") },
              ]}
            />
          )}
        </SettingRow>
      </div>

      <div id="sec-a11y-font" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What is Atkinson Hyperlegible?")} helpId="settings-a11y-font">
              <p>
                {say(
                  "A typeface drawn to be easy to read, with letters that are easy to tell apart.",
                )}
              </p>
              <p>
                {say("It replaces PM’s text and heading fonts. Code keeps its fixed-width font.")}
              </p>
            </Explain>
          }
          action={legibleFont && <ResetLink onReset={() => setLegibleFont(false)} />}
        >
          {say("Legible font")}
        </SectionLabel>
        <SettingRow label={say("Use Atkinson Hyperlegible")}>
          {(a11y) => <Toggle {...a11y} checked={legibleFont} onChange={setLegibleFont} />}
        </SettingRow>
      </div>

      <div id="sec-a11y-color" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain
              title={say("What does the colour-blind palette change?")}
              helpId="settings-a11y-color"
            >
              <p>
                {say(
                  "The colours that tell things apart: status badges, Map nodes and the calendar colours. They switch to the Okabe–Ito set, chosen to stay distinct with common kinds of colour vision.",
                )}
              </p>
              <p>
                {say(
                  "Your look, colour scheme and light or dark stay as you chose them. Words and icons stay too, so nothing relies on colour alone.",
                )}
              </p>
            </Explain>
          }
          action={colorblind && <ResetLink onReset={() => setColorblind(false)} />}
        >
          {say("Colour")}
        </SectionLabel>
        <SettingRow label={say("Colour-blind-safe palette")}>
          {(a11y) => <Toggle {...a11y} checked={colorblind} onChange={setColorblind} />}
        </SettingRow>
        <ColourSample />
      </div>

      <div id="sec-a11y-keys" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("When would I turn these off?")} helpId="settings-a11y-keys">
              <p>
                {say(
                  "If you often press a key by accident, or if you control your computer by talking, with a program like Dragon, Voice Access or Voice Control.",
                )}
              </p>
              <p>
                {say(
                  "Such a program can type a word you say letter by letter. Say “cat” while the Calendar is open and you aren’t writing anywhere, and PM gets a c first: it starts a new event you never asked for.",
                )}
              </p>
              <p>
                {say(
                  "PM’s own voice input never does this, as its words only go into the field you are in. The arrow keys, shortcuts with Ctrl or Cmd, and every button work either way.",
                )}
              </p>
            </Explain>
          }

          action={
            !characterShortcuts && <ResetLink onReset={() => writeCharacterShortcuts(true)} />
          }
        >
          {say("Keyboard")}
        </SectionLabel>
        <SettingRow
          label={say("Single-key shortcuts")}
          description={say(
            "On the Calendar, t goes to today, c starts a new event and Shift+C a quick one.",
          )}
        >
          {(a11y) => (
            <Toggle {...a11y} checked={characterShortcuts} onChange={writeCharacterShortcuts} />
          )}
        </SettingRow>
      </div>

      <TabResetSection
        tabName={say("Accessibility")}
        isDefault={accessibilityIsDefault && characterShortcuts}
        onReset={() => {
          resetAccessibility();
          resetKeyboardPrefs();
        }}
        confirmBody={
          <p>
            {say(
              "This sets text size, contrast, density, motion, the legible font and the colour-blind palette to their defaults. The Calendar's single-key shortcuts are turned back on. Your look, colours and light or dark aren't affected.",
            )}
          </p>
        }
      />
    </>
  );
}
