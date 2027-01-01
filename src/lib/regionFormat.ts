// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings, General, "Region format": the clock, numbers, money, and the names of months and weekdays, written
// as this computer does (the default), or as one of the places below does. This file turns the choice into the
// locale every page writes with (`kit/lib/region.ts`), and tells the root, from which the mods hear it
// (`mods/modTheme.ts`).
//
// Kept in this webview's storage, so the first draw is right and PM's other windows hear of a change, with a
// copy in the vault's settings for a computer that has none yet. What the computer itself uses is asked of the
// operating system, since a web engine can only name its own language. The last answer is kept too, for the
// first draw.

import { AMERICAN, BRITISH, knownLocale, regionLocale, setRegionLocale } from "../kit/lib/region";
import { isTearingDown } from "../kit/lib/teardown";
import { getPref, osRegionFormat, setPref } from "./ipc";

/** The ways of writing there are to choose from, each by a place that writes so. The words are what is saved. */
const REGION_LOCALES = {
  british: BRITISH,
  american: AMERICAN,
  german: "de-DE",
  french: "fr-FR",
  swiss: "de-CH",
  indian: "en-IN",
  chinese: "zh-CN",
} as const;

export type RegionFormat = "computer" | keyof typeof REGION_LOCALES;

const PREF = "region_format";
const CHOICE_KEY = "pm.region.format";
const COMPUTER_KEY = "pm.region.computer";

const isChoice = (v: unknown): v is RegionFormat =>
  typeof v === "string" && (v === "computer" || Object.keys(REGION_LOCALES).includes(v));

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  if (isTearingDown()) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* it holds until PM closes */
  }
}

let choice: RegionFormat | null = null;
/** The computer's own tag, "" when it names none, or null while nobody has said. */
let computer: string | null = null;
const listeners = new Set<() => void>();

export const regionFormat = (): RegionFormat => choice ?? "computer";

export function onRegionFormat(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** The locale to write with, or null to leave it to the web engine (outside PM's own app, where there is no
 *  operating system to ask). A computer that doesn't say which format it uses gets the British one. */
function localeInUse(): string | null {
  if (choice !== null && choice !== "computer") return REGION_LOCALES[choice];
  return computer === null ? null : (knownLocale(computer) ?? BRITISH);
}

function apply(): void {
  setRegionLocale(localeInUse());
  const root = document.documentElement;
  const locale = regionLocale();
  if (locale) root.dataset.region = locale;
  else delete root.dataset.region;
  for (const tell of [...listeners]) tell();
}

export function chooseRegionFormat(next: RegionFormat): void {
  choice = next;
  store(CHOICE_KEY, next);
  apply();
  if (!isTearingDown()) void setPref(PREF, next).catch(() => {});
}

function readStorage(): void {
  const kept = stored(CHOICE_KEY);
  choice = isChoice(kept) ? kept : null;
  computer = stored(COMPUTER_KEY);
}

async function askComputer(): Promise<void> {
  try {
    const tag = (await osRegionFormat()) ?? "";
    if (tag === computer) return;
    computer = tag;
    store(COMPUTER_KEY, tag);
    apply();
  } catch {
    /* no answer: the last one stands */
  }
}

/** The vault's copy, for a webview that has no choice of its own. The store may still be locked: asked again
 *  when PM says its settings have changed. */
async function askVault(): Promise<void> {
  if (choice !== null) return;
  try {
    const kept = await getPref(PREF);
    if (choice !== null || !isChoice(kept)) return;
    choice = kept;
    store(CHOICE_KEY, kept);
    apply();
  } catch {
    /* not open yet */
  }
}

/** Follow the setting for as long as this window is open. Called once, before the first draw. */
export function watchRegionFormat(): () => void {
  readStorage();
  apply();
  void askComputer();
  void askVault();
  const onStorage = (e: StorageEvent) => {
    if (e.key !== CHOICE_KEY && e.key !== COMPUTER_KEY) return;
    readStorage();
    apply();
  };
  // The computer's own format can be changed while PM is open.
  const onFocus = () => void askComputer();
  const onSettings = () => void askVault();
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", onFocus);
  window.addEventListener("pm:settings-changed", onSettings);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("pm:settings-changed", onSettings);
  };
}
