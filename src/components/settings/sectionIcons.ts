// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A picture for each Settings section, in the house idiom (24×24, stroke). Kept as path data because it is
// drawn twice: as an `<svg>` in the list of sections, and as a CSS mask on the section's own panel, so that
// the ~50 sections need no markup of their own for it (`sectionIconStyles`).

const D = {
  palette:
    "M12 3a9 9 0 1 0 0 18c1.2 0 1.7-1 1.3-2-.5-1.3.3-2.5 1.7-2.5H17a4 4 0 0 0 4-4C21 7 17 3 12 3zM7.5 12h.01M9.5 7.5h.01M14.5 7.5h.01",
  type: "M4 7V4.5h16V7M12 4.5v15M9 19.5h6",
  layers: "m12 3 9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5",
  corners: "M4 11V8a4 4 0 0 1 4-4h3M20 13v3a4 4 0 0 1-4 4h-3",
  columns: "M3.5 5h17v14h-17zM9 5v14M9 10h11.5",
  contrast: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h5.5M12 12h9M12 16h5.5",
  target: "M5 5h14v14H5zM9.5 12h5M12 9.5v5",
  motion: "M3 8h9M3 12h6M3 16h9M15 6l6 6-6 6",
  drop: "M12 3s6.5 6.5 6.5 11.3a6.5 6.5 0 0 1-13 0C5.5 9.5 12 3 12 3z",
  keyboard: "M3 6.5h18v11H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8",
  focus: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 12h.01",
  open: "M14 4h6v6M20 4l-8.5 8.5M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.5h.01",
  again: "M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5",
  spark: "M12 3l2 6 6 2.5-6 2.5-2 6-2-6-6-2.5L10 9zM19 3v3M20.5 4.5h-3",
  key: "M7.5 11a4.75 4.75 0 1 0 0 9.5 4.75 4.75 0 0 0 0-9.5zM11 12l9.5-9.5M16.5 6.5l3 3",
  lock: "M5 11h14v9.5H5zM8 11V7.5a4 4 0 0 1 8 0V11M12 15v2",
  folder:
    "M3 18.5V5.5A1.5 1.5 0 0 1 4.5 4h4.7l2.3 2.75h8A1.5 1.5 0 0 1 21 8.25V18.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z",
  bring: "M12 3v11.5M7.5 10l4.5 4.5L16.5 10M4 16v3a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-3",
  send: "M12 15V3.5M7.5 8 12 3.5 16.5 8M4 16v3a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-3",
  bars: "M4 20V11M10 20V4M16 20v-6M21 20H3",
  chip: "M6 6h12v12H6zM10 10h4v4h-4zM9.5 2.5V6M14.5 2.5V6M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5",
  server: "M4 4h16v7H4zM4 13h16v7H4zM8 7.5h.01M8 16.5h.01",
  people:
    "M9 4.3a3.75 3.75 0 1 0 0 7.5 3.75 3.75 0 0 0 0-7.5zM2.5 20.5c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.7a3.75 3.75 0 0 1 0 6.6M18 15c2.2.8 3.5 2.8 3.5 5.5",
  battery: "M3 8h15v8H3zM21 11v2M6.5 11v2M10 11v2",
  box: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  tick: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.3l2.8 2.7L16 9.5",
  heart:
    "M12 20.5S3.5 15.6 3.5 9.4A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8.5 2.4c0 6.2-8.5 11.1-8.5 11.1zM7 12h2.5l1.5-2.5 2 4 1.2-1.5H17",
  screen: "M3 4h18v12.5H3zM8.5 20.5h7M12 16.5v4",
  file: "M6 3h8l5 5v13H6zM14 3v5h5M9.5 13h6M9.5 17h6",
  globe:
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3.5 6 3.5 9s-.5 6-3.5 9c-3-3-3.5-6-3.5-9S9 6 12 3z",
  shield: "M12 3l7.5 2.7v5.8c0 4.5-3 7.7-7.5 9.5-4.5-1.8-7.5-5-7.5-9.5V5.7z",
  bin: "M4 7h16M9 7V4h6v3M6 7l1 13.5h10L18 7M10 11v6M14 11v6",
  scales: "M12 4v16M7 20h10M5 7h14M5 7l-2.5 6h5zM19 7l-2.5 6h5z",
  repeat: "M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3",
  calendar: "M4 6h16v15H4zM4 11h16M8 3v4M16 3v4",
  mail: "M3 5.5h18v13H3zM3.5 6.5 12 13l8.5-6.5",
  cloud: "M7 19a4.75 4.75 0 0 1-.6-9.46 6 6 0 0 1 11.6 1.2A4.2 4.2 0 0 1 17.5 19z",
  code: "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5",
  gauge: "M4 18a9 9 0 1 1 16 0M12 14l4-5M12 14h.01",
  google: "M20.5 12.25H12.75M20.5 12.25a8.5 8.5 0 1 1-2.6-6.4",
  squares: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  link: "M10 13.5a4.5 4.5 0 0 0 6.8.5l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.7 1.7M14 10.5a4.5 4.5 0 0 0-6.8-.5l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.7-1.7",
  mic: "M12 3a3 3 0 0 0-3 3v5.5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8.5 21.5h7",
  speaker: "M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10",
  phone:
    "M7.5 2.5h9A1.5 1.5 0 0 1 18 4v16a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V4a1.5 1.5 0 0 1 1.5-1.5zM10.5 18.5h3",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
} as const;

const ICONS: Record<string, keyof typeof D> = {
  "sec-general-appearance": "palette",
  "sec-look-type": "type",
  "sec-look-level": "layers",
  "sec-look-motion": "corners",
  "sec-look-settings": "columns",
  "sec-a11y-text": "type",
  "sec-a11y-contrast": "contrast",
  "sec-a11y-density": "target",
  "sec-a11y-motion": "motion",
  "sec-a11y-font": "file",
  "sec-a11y-color": "drop",
  "sec-a11y-keys": "keyboard",
  "sec-general-language": "globe",
  "sec-general-focus": "focus",
  "sec-general-open": "open",
  "sec-general-nav": "columns",
  "sec-general-timezone": "clock",
  "sec-general-region": "type",
  "sec-general-help": "help",
  "sec-general-setup": "spark",
  "sec-ai-models": "spark",
  "sec-ai-keys": "key",
  "sec-ai-computer": "chip",
  "sec-ai-local-models": "box",
  "sec-ai-review": "folder",
  "sec-ai-memory": "bring",
  "sec-ai-usage": "bars",
  "sec-assistant-may": "spark",
  "sec-assistant-waiting": "help",
  "sec-assistant-plan": "clock",
  "sec-assistant-log": "again",
  "sec-assistant-apps": "plug",
  "sec-assistant-watching": "file",
  "sec-assistant-chats": "shield",
  "sec-assistant-reads": "layers",
  "sec-assistant-try": "code",
  "sec-localai-power": "battery",
  "sec-devices-linked": "phone",
  "sec-devices-how": "link",
  "sec-devices-both": "repeat",
  "sec-power-saving": "battery",
  "sec-power-what": "tick",
  "sec-power-models": "chip",
  "sec-power-more": "plug",
  "sec-localai-lifecycle": "gauge",
  "sec-search-files": "file",
  "sec-search-web": "globe",
  "sec-voice-by": "mic",
  "sec-voice-aloud": "speaker",
  "sec-voice-tidy": "spark",
  "sec-connectors-device": "folder",
  "sec-connectors-google": "google",
  "sec-connectors-microsoft": "squares",
  "sec-connectors-apple": "cloud",
  "sec-connectors-other-mail": "mail",
  "sec-connectors-notion": "file",
  "sec-connectors-links": "link",
  "sec-connectors-calendars": "calendar",
  "sec-connectors-people": "people",
  "sec-connectors-files": "folder",
  "sec-connectors-mail": "mail",
  "sec-connectors-health": "heart",
  "sec-connectors-health-files": "heart",
  "sec-connectors-sign-ins": "key",
  "sec-connectors-speed": "gauge",
  "sec-data-data": "shield",
  "sec-data-applock": "lock",
  "sec-data-apps": "plug",
  "sec-data-record": "gauge",
  "sec-data-remove": "bin",
  "sec-data-license": "scales",
  "sec-backup-passphrase": "key",
  "sec-backup-save": "send",
  "sec-backup-places": "cloud",
  "sec-backup-auto": "repeat",
  "sec-backup-mods": "plug",
  "sec-backup-copies": "cloud",
  "sec-backup-restore": "again",
  "sec-storage-builtin": "box",
  "sec-storage-mods": "plug",
  "sec-storage-old": "bin",
  "sec-dev-mode": "code",
  "sec-dev-languages": "globe",
  "sec-dev-api": "file",
  "sec-dev-endpoints": "link",
  "sec-dev-limits": "gauge",
  "sec-dev-running": "motion",
  "sec-dev-testmods": "plug",
  "sec-dev-testkeys": "key",
  "sec-reset": "again",
};

/** A section's picture, as path data; none for an id nobody has drawn (the test says which). */
export const sectionIcon = (id: string): string | undefined => {
  const name = ICONS[id];
  return name && D[name];
};

/** Hands each section its picture as `--sec-icon`, a mask for settings.css to paint. */
export const sectionIconStyles = (ids: readonly string[]): string =>
  ids
    .map((id) => {
      const d = sectionIcon(id);
      if (!d) return "";
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'><path d='${d}'/></svg>`;
      return `#${id}{--sec-icon:url("data:image/svg+xml,${encodeURIComponent(svg)}")}`;
    })
    .join("");
