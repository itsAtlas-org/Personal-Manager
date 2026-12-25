// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The design system's rules, held for News's own sources. Core's guards (src/theme/designGuards.test.ts)
// read PM's src/ tree and never see a mod's folder, so the ones that apply to what News draws by hand are
// here: the labels, the topic buttons and the one panel. The kit's controls are core's, and News opens no
// dialog. The house rule on the words themselves is held here too.

import { describe, expect, it } from "vitest";
import manifest from "../manifest.json";

const RAW = import.meta.glob("./**/*.{ts,tsx,css,html}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Source path (relative to the mod's src/) and contents, tests excluded: a test may quote what is
 *  forbidden. */
const SOURCES = Object.entries(RAW)
  .map(([path, text]) => [path.replace(/^\.\//, ""), text] as const)
  .filter(([path]) => !/\.test\.tsx?$/.test(path));

const filesWith = (pattern: RegExp): string[] =>
  SOURCES.filter(([, text]) => pattern.test(text)).map(([path]) => path);

/** What follows each `<tag` in a file. */
const tagsOf = (path: string, tag: string): string[] => {
  const text = SOURCES.find(([p]) => p === path)?.[1] ?? "";
  return text.split(new RegExp(`<${tag}(?=\\s)`)).slice(1);
};

describe("the design system's rules", () => {
  it("`text-faint` is decorative, and News has nothing that is", () => {
    expect(filesWith(/text-faint/)).toEqual([]);
  });

  it("every colour is one of PM's tokens, so every theme and contrast level reaches it", () => {
    // Not "&#128;", which is a character in a feed.
    expect(filesWith(/(?<!&)#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i)).toEqual([]);
  });

  it("every <label> names its control: SwitchRow has the only one", () => {
    expect(filesWith(/<label\s/)).toEqual(["components/SwitchRow.tsx"]);
    const labels = tagsOf("components/SwitchRow.tsx", "label");
    expect(labels.map((tag) => tag.startsWith(" id={`${id}-label`} htmlFor={id}"))).toEqual([true]);
  });

  // `--border2` is too faint to be the only edge of a control (WCAG 1.4.11), and right on a panel.
  it("the only border-border2 is on the briefing's panel", () => {
    expect(filesWith(/(?<![\w-])border-border2\b/)).toEqual(["components/BriefingPanel.tsx"]);
    const [panel] = tagsOf("components/BriefingPanel.tsx", "section");
    expect(panel).toContain("border border-border2 bg-surface");
  });

  it("the chosen topic is edged in --ink4, and every topic is large enough to press", () => {
    const [topic] = tagsOf("components/Header.tsx", "button");
    expect(topic).toContain('"border-ink4 bg-surface font-medium text-ink"');
    expect(topic).toContain("min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)]");
  });
});

it("nothing News says or its sources hold has an en or em dash or an arrow in it", () => {
  const marks = /[\u2013\u2014\u2190-\u21ff]/;
  expect(filesWith(marks)).toEqual([]);
  expect(JSON.stringify(manifest)).not.toMatch(marks);
});
