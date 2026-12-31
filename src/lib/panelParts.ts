// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pieces of PM's small always-on-top window: which it shows, and the words for them that Rust keeps and
// a command carries (`open_anywhere/panel.rs`), such as `briefing+upcoming+assistant-one`.

import type { FocusReplies } from "./focusPrefs";
import { say } from "../kit/lib/words";

/** In the order they stand in the window. The assistant's box is always under the rest. */
export const PANEL_PARTS = [
  { id: "briefing", label: say("Today's briefing") },
  { id: "tasks", label: say("Today's tasks") },
  { id: "upcoming", label: say("Upcoming, from your calendar") },
  { id: "assistant", label: say("The assistant") },
] as const;

export type PanelPart = (typeof PANEL_PARTS)[number]["id"];

/** How the assistant answers there: as chosen for Focus, or its own way. */
export type PanelReplies = FocusReplies | "focus";

export interface Panel {
  parts: ReadonlySet<PanelPart>;
  replies: PanelReplies;
}

/** The briefing with the assistant's box under it: what the tray and "Always on top" open. */
export const USUAL_PANEL: Panel = {
  parts: new Set<PanelPart>(["briefing", "assistant"]),
  replies: "focus",
};

const REPLIES = new Map<string, PanelReplies>([
  ["assistant", "focus"],
  ["assistant-one", "one"],
  ["assistant-texting", "texting"],
]);

/** The pieces a word of Rust's names, or null when it isn't one. */
export function readPanel(words: string): Panel | null {
  const parts = new Set<PanelPart>();
  let replies: PanelReplies = "focus";
  for (const word of words.split("+")) {
    const style = REPLIES.get(word);
    if (style) replies = style;
    const part = style ? "assistant" : PANEL_PARTS.find((p) => p.id === word)?.id;
    if (!part || parts.has(part)) return null;
    parts.add(part);
  }
  return { parts, replies };
}

export const writePanel = ({ parts, replies }: Panel): string =>
  PANEL_PARTS.filter((p) => parts.has(p.id))
    .map((p) => (p.id === "assistant" && replies !== "focus" ? `assistant-${replies}` : p.id))
    .join("+");

const TARGET = "panel:";

/** The pieces a choice of what the key opens stands for, or null when it opens something else. */
export const panelOfTarget = (target: string): Panel | null =>
  target.startsWith(TARGET) ? readPanel(target.slice(TARGET.length)) : null;

export const targetOfPanel = (panel: Panel): string => TARGET + writePanel(panel);

/** What the window calls itself, on the strip that moves it. */
export function panelTitle({ parts }: Panel): string {
  const [only, more] = PANEL_PARTS.filter((p) => p.id !== "assistant" && parts.has(p.id));
  if (!only) return say("Assistant");
  if (more) return say("Today");
  return only.id === "upcoming" ? say("Upcoming") : only.label;
}
