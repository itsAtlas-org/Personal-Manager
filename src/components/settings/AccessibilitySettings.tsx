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

import { Explain, SectionLabel, SegmentedControl, SettingRow, Toggle } from "../ui";
import { useTheme, type FontScale, type Density, type Contrast } from "../../theme";
import {
  resetKeyboardPrefs,
  useCharacterShortcuts,
  writeCharacterShortcuts,
} from "../../lib/keyboardPrefs";
import { ResetLink, TabResetSection } from "./ResetControls";

// The Text-size steps. Kept here (and mirrored in LookSettings) rather
// than exported, so this component file exports only its component (react-refresh hygiene).
const FONT_SIZE_OPTIONS: ReadonlyArray<{ value: FontScale; label: string; title: string }> = [
  { value: "small", label: "Small", title: "90%" },
  { value: "default", label: "Default", title: "100%" },
  { value: "large", label: "Large", title: "115%" },
  { value: "xlarge", label: "XL", title: "130%" },
];

const DENSITY_OPTIONS: ReadonlyArray<{ value: Density; label: string; title: string }> = [
  { value: "standard", label: "Standard", title: "24px touch targets (WCAG 2.5.8)" },
  {
    value: "comfortable",
    label: "Comfortable",
    title: "Larger, 44px targets for lower precision",
  },
];

const CONTRAST_OPTIONS: ReadonlyArray<{ value: Contrast; label: string; title: string }> = [
  { value: "aa", label: "AA", title: "Meets WCAG 1.4.3 (4.5:1 body text)" },
  { value: "high", label: "High", title: "AAA — 7:1 body text, firmer borders" },
];

export function AccessibilitySettings() {
  const {
    fontScale,
    setFontScale,
    density,
    setDensity,
    motion,
    setMotion,
    reduceMotion,
    setReduceMotion,
    legibleFont,
    setLegibleFont,
    colorblind,
    setColorblind,
    contrast,
    setContrast,
    accessibilityIsDefault,
    resetAccessibility,
  } = useTheme();
  // Per device, in localStorage rather than the theme: it is read at the key press, not applied to
  // the document.
  const characterShortcuts = useCharacterShortcuts();

  return (
    <>
      <div id="sec-a11y-text" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title="What does text size change?" helpId="settings-a11y-text">
              <p>
                All of PM’s text and spacing together, like a browser’s zoom. It is the same setting
                as on the Look page.
              </p>
              <p>At very large sizes a few places may not yet fit neatly.</p>
            </Explain>
          }

          action={fontScale !== "default" && <ResetLink onReset={() => setFontScale("default")} />}
        >
          Text size
        </SectionLabel>
        <SettingRow label="Size">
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
            <Explain title="What does High contrast do?" helpId="settings-a11y-contrast">
              <p>AA is the standard: body text stands out at least 4.5 to 1.</p>
              <p>
                High goes to 7 to 1 and firms up the faintest text and the edges. Good in a bright
                room or on a dim screen.
              </p>
            </Explain>
          }
          action={contrast !== "aa" && <ResetLink onReset={() => setContrast("aa")} />}
        >
          Contrast
        </SectionLabel>
        <SettingRow label="Text & edge contrast">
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
            <Explain title="What is density?" helpId="settings-a11y-density">
              <p>How big buttons and other targets are.</p>
              <p>
                Standard meets the recommended 24px minimum. Comfortable makes them 44px, which
                helps if precise clicking is hard, or on a touchscreen.
              </p>
            </Explain>
          }

          action={density !== "standard" && <ResetLink onReset={() => setDensity("standard")} />}
        >
          Controls &amp; touch targets
        </SectionLabel>
        <SettingRow label="Density">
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
            <Explain title="What do the motion choices do?" helpId="settings-a11y-motion">
              <p>
                Full includes each look’s own small flourishes. Calm keeps only movement that says
                something happened. Off stops it all.
              </p>
              <p>
                If your computer asks for less motion, PM always listens. It is the same setting as
                on the Look page.
              </p>
            </Explain>
          }
          action={reduceMotion && <ResetLink onReset={() => setReduceMotion(false)} />}
        >
          Motion
        </SectionLabel>
        <SettingRow label="Animations">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={motion}
              onChange={setMotion}
              options={[
                { value: "full", label: "Full" },
                { value: "calm", label: "Calm" },
                { value: "off", label: "Off" },
              ]}
            />
          )}
        </SettingRow>
      </div>

      <div id="sec-a11y-font" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title="What is Atkinson Hyperlegible?" helpId="settings-a11y-font">
              <p>A typeface drawn to be easy to read, with letters that are easy to tell apart.</p>
              <p>It replaces PM’s text and heading fonts. Code keeps its fixed-width font.</p>
            </Explain>
          }
          action={legibleFont && <ResetLink onReset={() => setLegibleFont(false)} />}
        >
          Legible font
        </SectionLabel>
        <SettingRow label="Use Atkinson Hyperlegible">
          {(a11y) => <Toggle {...a11y} checked={legibleFont} onChange={setLegibleFont} />}
        </SettingRow>
      </div>

      <div id="sec-a11y-color" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain
              title="What does the colour-blind palette change?"
              helpId="settings-a11y-color"
            >
              <p>
                The colours that tell things apart: status badges, Map nodes and the calendar
                colours. They switch to the Okabe–Ito set, chosen to stay distinct with common kinds
                of colour vision.
              </p>
              <p>
                Your look, colour scheme and light or dark stay as you chose them. Words and icons
                stay too, so nothing relies on colour alone.
              </p>
            </Explain>
          }
          action={colorblind && <ResetLink onReset={() => setColorblind(false)} />}
        >
          Colour
        </SectionLabel>
        <SettingRow label="Colour-blind-safe palette">
          {(a11y) => <Toggle {...a11y} checked={colorblind} onChange={setColorblind} />}
        </SettingRow>
      </div>

      <div id="sec-a11y-keys" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title="Which keys are single-key shortcuts?" helpId="settings-a11y-keys">
              <p>
                On the Calendar, t jumps to today, c starts a new event and Shift+C a quick one, j
                or n goes forward and k or p back.
              </p>
              <p>
                A word spoken to speech input, or a key pressed by accident, can set one off.
                Turning this off removes them (WCAG 2.2, 2.1.4).
              </p>
              <p>
                The arrow keys, shortcuts with Ctrl or Cmd, and keys that only work inside a field
                you are typing in still work.
              </p>
            </Explain>
          }

          action={
            !characterShortcuts && <ResetLink onReset={() => writeCharacterShortcuts(true)} />
          }
        >
          Keyboard
        </SectionLabel>
        <SettingRow
          label="Single-key shortcuts"
          description="Turns off the Calendar's t, c, Shift+C, j, k, n and p, which speech input or a stray key press can set off. The arrow keys and every button still work."
        >
          {(a11y) => (
            <Toggle {...a11y} checked={characterShortcuts} onChange={writeCharacterShortcuts} />
          )}
        </SettingRow>
      </div>

      <TabResetSection
        tabName="Accessibility"
        isDefault={accessibilityIsDefault && characterShortcuts}
        onReset={() => {
          resetAccessibility();
          resetKeyboardPrefs();
        }}
        confirmBody={
          <p>
            This sets text size, contrast, density, motion, the legible font and the colour-blind
            palette to their defaults. The Calendar's single-key shortcuts are turned back on. Your
            look, colours and light or dark aren't affected.
          </p>
        }
      />
    </>
  );
}
