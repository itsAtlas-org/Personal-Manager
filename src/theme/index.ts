// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Public surface of the theme layer. Components import from "../theme" (or "../../theme").

export {
  SYSTEMS,
  MODES,
  MODE_PREFS,
  DEPTHS,
  ROLES,
  STATUS_KEYS,
  FONTS,
  RADII,
  ACCENTS,
  accentName,
  STATUS,
  LOOK_NAMES,
  MODE_WORDS,
  LEGACY_SYSTEMS,
  CORNERS,
  FONT_CHOICES,
  MOTIONS,
} from "./profiles";
export type {
  System,
  Mode,
  ModePref,
  Depth,
  Density,
  Contrast,
  Role,
  StatusKey,
  Fonts,
  Corners,
  Dots,
  DotWeight,
  FontChoice,
  Motion,
} from "./profiles";

export { oklabLCH, hexA } from "./oklab";
export type { OkLCH } from "./oklab";

export { themeVars, applyTheme, accentHex, schemeSwatch } from "./tokens";
export type { ThemeVars } from "./tokens";

export { resolveMode, prefersDark } from "./resolveMode";
export type { ModeResolution, ModeSource } from "./resolveMode";

export { sunTimes, isDaytime, nextTransition } from "./solar";
export type { SunTimes } from "./solar";

export {
  coordsForTimezone,
  deviceCoords,
  parseCoords,
  formatCoords,
  deviceTimeZone,
  deviceTimeZoneOrNull,
  coordsFor,
  allTimeZones,
  isValidTimeZone,
} from "./timezones";
export type { Coords } from "./timezones";

export { ThemeProvider, useTheme } from "./ThemeContext";
export type { ThemeState, FontScale } from "./ThemeContext";

export { UserTimeProvider, useUserTime, useOptionalUserTime } from "./UserTimeContext";
export type { UserTime, UserTimeSurface } from "./UserTimeContext";
export { useDeviceZone, useSameDateAcrossZones } from "./useDeviceZone";

export { useDepth } from "./depth";
export type { DepthState } from "./depth";

export { prefersReducedMotion, scrollBehavior } from "./motion";

export {
  sourcePalette,
  sourceColors,
  calendarColors,
  serviceColor,
  sourceShapeIndex,
  milestoneColor,
  pinboardColor,
  birthdayColor,
  taskColor,
  modColors,
} from "./sourcePalette";
