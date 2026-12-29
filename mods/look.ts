// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What every first-party mod needs, beyond the kit, to wear PM's look: the faces (fonts.ts), the
// choices PM sends as variables, and a stand-in for the variables an older PM doesn't send. Shared, so
// the four mods can't drift apart.

import { FACES } from "./fonts";

type Vars = Readonly<Record<string, string>>;

/** The roles a card (`--pp-`) and a menu (`--mn-`) each have a set of (src/kit/looks.css). */
const ROLES = [
  "bg",
  "panel",
  "surface",
  "border",
  "border2",
  "rule",
  "ink",
  "ink2",
  "ink3",
  "ink4",
  "faint",
  "st-due",
  "st-blocked",
  "st-quick",
  "st-look",
  "st-part",
  "st-track",
  "accent",
  "accent-text",
  "accent-ink",
  "accent-soft",
] as const;

/**
 * PM's variables, with the ones an older PM doesn't send worked out from the ones it does: without
 * them the kit's own guess (today's default look) would paint a card or a menu in colours that are
 * not the ones round it. A PM that sends them is taken at its word.
 */
export function olderPmVars(vars: Vars, mode: "light" | "dark"): Vars {
  // A theme without even an accent is no PM's: there is nothing to work a card out from.
  if (vars["--pp-bg"] !== undefined || vars["--bg"] === undefined || !vars["--accent"]) return vars;
  const out: Record<string, string> = { ...vars };
  const copy = (to: string, from: string) => {
    const value = vars[`--${from}`];
    if (value !== undefined) out[`--${to}`] = value;
  };
  for (const prefix of ["pp-", "mn-"]) {
    for (const role of ROLES) copy(prefix + role, role);
    out[`--${prefix}scheme`] = mode;
  }
  // The one thing that needs you, in the accent: the older looks had no colour of its own for it.
  for (const role of ["bg", "panel", "surface"]) copy(`hc-${role}`, "accent");
  for (const role of ["border", "border2", "rule", "ink", "ink2", "ink3", "ink4", "faint"])
    copy(`hc-${role}`, "accent-ink");
  copy("hot", "accent");
  copy("hot-ink", "accent-ink");
  copy("hot-text", "accent-text");
  copy("hot-soft", "accent-soft");
  copy("num", "ui");
  return out;
}

/** What the person chose over the look, which PM sends as variables (`modTheme.ts`): the snapshot
 *  has no field for them. An older PM sends none, and the look's own stand. */
export function chosenOverLook(vars: Vars): {
  motion?: string;
  corners?: string;
  font?: string;
  contrast?: string;
} {
  const pick = (name: string, allowed: readonly string[]) => {
    const value = vars[name];
    return value !== undefined && allowed.includes(value) ? value : undefined;
  };
  return {
    motion: pick("--pm-motion", ["full", "calm", "off"]),
    corners: pick("--pm-corners", ["theme", "square", "soft", "round"]),
    font: pick("--pm-font", ["theme", "serif", "mono", "system", "atkinson"]),
    contrast: pick("--pm-contrast", ["aa", "high"]),
  };
}

const worn = new Set<string>();

/** The first family a font list names, unquoted. */
const firstFamily = (list: string | undefined) =>
  (list ?? "")
    .split(",")[0]
    .trim()
    .replace(/^["']|["']$/g, "");

/** Give the page the faces the theme's font lists name, and no others: each is decoded the first
 *  time it is asked for. Where the engine can't (a test's DOM), the fallback faces in the lists stay. */
export function wearFonts(
  vars: Vars,
  doc = typeof document === "undefined" ? null : document,
): void {
  const win = doc?.defaultView as (Window & typeof globalThis) | null | undefined;
  if (!doc || !win || typeof win.FontFace !== "function" || !doc.fonts) return;
  const wanted = new Set(["--head", "--ui", "--num", "--mono"].map((n) => firstFamily(vars[n])));
  for (const face of FACES) {
    const key = `${face.family} ${face.weight} ${face.style}`;
    if (!wanted.has(face.family) || worn.has(key)) continue;
    worn.add(key);
    try {
      const raw = win.atob(face.data.slice(face.data.indexOf(",") + 1));
      const bytes = win.Uint8Array.from(raw, (c) => c.charCodeAt(0));
      doc.fonts.add(
        new win.FontFace(face.family, bytes, { weight: face.weight, style: face.style }),
      );
    } catch {
      /* this face falls back to the next in the list */
    }
  }
}
