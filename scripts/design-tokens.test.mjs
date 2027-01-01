// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The token system's own guard: every colour utility and every `var(--…)` in `src/` names something
// that actually exists.
//
// WHY THIS EXISTS. Tailwind v4 emits NOTHING for an unrecognised utility — no warning, no build
// failure, no runtime error, no console noise. `text-ink1` sat on the duplicate-document title in
// `DuplicatesPanel` and `hover:bg-bg2` on the radio rows in `DeleteProjectDialog`. The first was
// invisible (preflight's `button { color: inherit }` happened to paint the intended colour anyway,
// so it would have broken the day any wrapper set a colour); the second silently removed the hover
// highlight from a row that still said `cursor-pointer`. Neither could be seen in a diff, a build
// log or a screenshot. A token name one character off a real one is indistinguishable from a
// working one until someone looks — which is the definition of a rule that needs a machine.
//
// The two edits that motivated this are one word each. The rule is the deliverable.
//
// WHY IT LIVES IN scripts/ AND NOT src/theme/designGuards.test.ts. The authority on which colour
// utilities exist is the `@theme inline` block in `src/index.css`; anything else is a proxy. Vitest
// stubs CSS imports to an empty string (`test.css` defaults to false) — verified through `?raw`,
// `as: "raw"` and `import.meta.glob` alike — so a test inside `src/` cannot read that block at all,
// and `node:fs` is unavailable there because the frontend tsconfig deliberately carries no
// `@types/node`. This lane is plain Node, sits outside that tsconfig, and is already collected by
// the same `just frontend-test` run (registered at `check-files-in-place.mjs:141`), so it needs no
// justfile recipe, no `pr.yml` step and no ci-membership row.
//
// WHY NOT ESLINT. `eslint-plugin-tailwindcss`'s `no-custom-classname` is not v4-ready — v4 has no JS
// config to introspect, the theme lives in CSS — and it would add a devDependency for a job that is
// ~60 lines here. That is the wrong trade against the repo's lean-deps rule (I-18).
//
// SCOPE, deliberately. Only PM's OWN role namespace is checked. `text-stone-400` and `bg-red-500`
// still pass, because the default Tailwind palette stays available through the reskin transition
// (see the `@theme` comment in index.css); banning it is a separate and much larger decision.
// Inside the namespace where this bug class lives, the check is exact: `ink5`, `border3`,
// `st-urgent` and `accent-softer` all fail here.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { GLASS } from "../src/kit/design/tokens.ts";
import { DENSITY_VARS, themeVars } from "../src/theme/tokens.ts";
import { contrastRatio } from "../src/theme/oklab.ts";
import { labOf, lumOfSrgb, srgbOf } from "../src/theme/paint.ts";
import { ACCENTS, MODES, SYSTEMS } from "../src/theme/profiles.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const CSS = readFileSync(join(repoRoot, "src/index.css"), "utf8").replace(/\r\n/g, "\n");

/** The looks' stylesheets: `src/kit/looks.css` and one per surface. */
const LOOK_SHEETS = [
  "src/kit/looks.css",
  ...readdirSync(join(repoRoot, "src/styles")).map((f) => `src/styles/${f}`),
].map((path) => [path, readFileSync(join(repoRoot, path), "utf8")]);
const LOOK_CSS = LOOK_SHEETS.map(([, text]) => text).join("\n");

/** Every `.ts`/`.tsx` under `src/`, tests excluded — a test may legitimately quote what it forbids. */
function sources(dir = join(repoRoot, "src")) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      out.push([relative(repoRoot, full).replace(/\\/g, "/"), readFileSync(full, "utf8")]);
  }
  return out;
}
const SOURCES = sources().sort(([a], [b]) => a.localeCompare(b));

// ---------------------------------------------------------------------------------------------
// The two authorities: what Tailwind generates utilities for, and what gets written at runtime.
// ---------------------------------------------------------------------------------------------

const themeBlock = /@theme inline\s*\{([\s\S]*?)\n\}/.exec(CSS)?.[1] ?? "";
const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(CSS)?.[1] ?? "";

/** `--color-X: var(--Y)` → X ↦ Y. X is the utility suffix (`text-X`); Y is the property it reads. */
const THEME_COLORS = new Map(
  [...themeBlock.matchAll(/--color-([\w-]+)\s*:\s*var\(\s*(--[\w-]+)\s*\)/g)].map((m) => [
    m[1],
    m[2],
  ]),
);

/** The custom properties the bootstrap `:root` declares (first paint, before React mounts). */
const ROOT_PROPS = new Set([...rootBlock.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]));

/** Everything `applyTheme` writes onto <html> at runtime. Taken from the code that WRITES it, not a
 *  regex over it, so a renamed token is caught by construction. Every look in every scheme is read: a look
 *  with a sky or blocks of its own writes values another doesn't. */
const RUNTIME_PROPS = new Set([
  ...Object.entries(ACCENTS).flatMap(([look, schemes]) =>
    schemes.flatMap((scheme) => Object.keys(themeVars(look, "light", scheme))),
  ),
  ...Object.keys(DENSITY_VARS.standard),
  ...Object.keys(DENSITY_VARS.comfortable),
  "--dot-grid", // and this one, Daybook's dots
  "--font-scale", // applyTheme sets this one directly, outside both maps
]);

// ---------------------------------------------------------------------------------------------
// Rule 1 — every colour utility resolves to a token `@theme inline` defines.
// ---------------------------------------------------------------------------------------------

/** A colour name's family: its first dash-segment with trailing digits dropped
 *  (`ink2` → `ink`, `st-due` → `st`, `accent-soft` → `accent`). */
function family(name) {
  return name.split("-")[0].replace(/\d+$/, "");
}

/** The families PM owns, derived from the theme itself rather than hand-listed. Whole-SEGMENT
 *  comparison is what keeps this free of false positives: `text-start` has family `start`, not
 *  `st`, and `bg-blend-multiply` has family `blend`, so neither is read as a token reference. */
const PM_FAMILIES = new Set([...THEME_COLORS.keys()].map(family));

/** Utility prefixes that take a colour. Longest-first so `text-` can never be matched as `to-`. */
const COLOR_PREFIXES = [
  "placeholder",
  "decoration",
  "divide",
  "outline",
  "shadow",
  "stroke",
  "accent",
  "border",
  "caret",
  "ring",
  "fill",
  "from",
  "text",
  "via",
  "bg",
  "to",
].sort((a, b) => b.length - a.length);

const CLASS_TOKEN = new RegExp(
  `^(?:[\\w@\\-./%()[\\]]+:)*(${COLOR_PREFIXES.join("|")})-([\\w-]+)(?:/\\d+)?$`,
);

/** Every whitespace-separated token of every string/template literal in a file. Literals only, never
 *  raw text — otherwise a doc comment naming a token would register as a use of it. Tokens carrying
 *  an interpolation or an arbitrary `[…]` value are skipped: those are JIT-generated by design. */
function classTokens(text) {
  const out = [];
  for (const m of text.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
    const body = m[1] ?? m[2] ?? m[3];
    if (!body) continue;
    for (const tok of body.split(/\s+/))
      if (tok && !tok.includes("${") && !tok.includes("[")) out.push(tok);
  }
  return out;
}

describe("every colour utility names a token the theme defines", () => {
  const offenders = [];
  let inNamespace = 0;
  for (const [path, text] of SOURCES) {
    for (const tok of classTokens(text)) {
      const m = CLASS_TOKEN.exec(tok);
      if (!m) continue;
      const color = m[2];
      if (!PM_FAMILIES.has(family(color))) continue; // default palette — deliberately out of scope
      inNamespace += 1;
      if (!THEME_COLORS.has(color)) offenders.push(`${path}: ${tok}`);
    }
  }

  it("read the theme, and found utilities to check", () => {
    // A scan that matches nothing passes silently — the floor `gates-inspect-something` exists for.
    expect(THEME_COLORS.get("ink")).toBe("--ink");
    expect(THEME_COLORS.has("st-due")).toBe(true);
    expect(THEME_COLORS.has("ink1")).toBe(false);
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(inNamespace).toBeGreaterThan(500);
  });

  it("classifies real utilities without false positives", () => {
    // The exact collisions whole-segment family matching exists to survive.
    for (const safe of [
      "text-start",
      "text-stone-400",
      "bg-blend-multiply",
      "border-b",
      "border-2",
    ])
      expect(PM_FAMILIES.has(family(CLASS_TOKEN.exec(safe)[2]))).toBe(false);
    for (const real of ["text-ink2", "hover:bg-surface", "border-border2", "text-st-due"])
      expect(THEME_COLORS.has(CLASS_TOKEN.exec(real)[2])).toBe(true);
    // And the two that started this, as they were written.
    for (const dead of ["text-ink1", "hover:bg-bg2"]) {
      const color = CLASS_TOKEN.exec(dead)[2];
      expect(PM_FAMILIES.has(family(color))).toBe(true);
      expect(THEME_COLORS.has(color)).toBe(false);
    }
  });

  it("finds no class naming a token that does not exist", () => {
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Rule 2 — the same bug through the other door. `text-[var(--ink1)]` fails exactly as `text-ink1`
// does, and no class-name scan can see it: an arbitrary value IS JIT-generated, so the utility
// compiles and simply resolves to nothing. Green on arrival; it keeps the escape hatch shut.
// ---------------------------------------------------------------------------------------------

describe("every var(--…) reference resolves to a property something writes", () => {
  const defined = new Set([...ROOT_PROPS, ...RUNTIME_PROPS]);
  const offenders = [];
  let seen = 0;
  for (const [path, text] of SOURCES) {
    for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) {
      // `var(--st-${STATUS_KEY[status]})` (StatusBadge) is assembled at runtime and made safe by a
      // `Record<ProjectStatus, StatusKey>` — the type is the guard there, so skip the partial name.
      if (text.slice(m.index + m[0].length).startsWith("${")) continue;
      seen += 1;
      if (!defined.has(m[1])) offenders.push(`${path}: var(${m[1]})`);
    }
  }

  it("finds none in the looks' stylesheets either", () => {
    // A stylesheet may set a property of its own (`--dot: …`) and a component may hand it one inline.
    const local = new Set([...LOOK_CSS.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const inline = new Set(
      SOURCES.flatMap(([, text]) => [...text.matchAll(/["'[](--[\w-]+)["'\]:]/g)].map((m) => m[1])),
    );
    const unknown = LOOK_SHEETS.flatMap(([path, text]) =>
      [...text.matchAll(/var\(\s*(--[\w-]+)/g)]
        .map((m) => m[1])
        .filter((p) => !defined.has(p) && !local.has(p) && !inline.has(p))
        .map((p) => `${path}: var(${p})`),
    );
    expect(unknown).toEqual([]);
  });

  it("agrees with the tokens on how much of a pane is glass", () => {
    // The inks are worked out for the worst that can show through (GLASS), so a share changed in one place
    // alone would leave text nobody checked.
    const css = LOOK_SHEETS.find(([path]) => path === "src/kit/looks.css")[1];
    const share = (name, of) =>
      Number(
        new RegExp(
          `${name}: var\\(--glass-shine\\), color-mix\\(in srgb, var\\(${of}\\) (\\d+)%`,
        ).exec(css)?.[1],
      ) / 100;
    expect(share("--glass", "--pp-bg")).toBe(GLASS.pane);
    expect(share("--glass-float", "--mn-bg")).toBe(GLASS.float);
    const sheens = [...css.matchAll(/--glass-sheen: rgba\(255, 255, 255, ([\d.]+)\)/g)];
    expect(sheens.map((m) => Number(m[1]))).toEqual([GLASS.sheen.light, GLASS.sheen.dark]);
  });

  it("found references to check", () => {
    expect(seen).toBeGreaterThan(50);
    expect(defined.has("--tap-min")).toBe(true); // DENSITY_VARS
    expect(defined.has("--scrim")).toBe(true); // :root only — no runtime writer, by decision
    expect(defined.has("--ink1")).toBe(false);
  });

  it("finds no var() naming a property nothing defines", () => {
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Rule 3 — the three authorities agree.
//
// This is the one that catches the NEXT person rather than the last. Adding a token means editing
// three places: `ROLES`/`themeVars` (the runtime writer), `:root` (first paint) and `@theme inline`
// (the utility). Miss the third and `text-newrole` compiles to nothing — rule 1 above cannot see it,
// because a class naming a token that no longer exists and a token that never got a utility look
// identical from the call site. Miss the first and the utility resolves to nothing after mount.
// ---------------------------------------------------------------------------------------------

describe("the token map, the bootstrap :root and the runtime writer agree", () => {
  it("every generated colour utility reads a property applyTheme writes", () => {
    const unwritten = [...THEME_COLORS.entries()]
      .filter(([, prop]) => !RUNTIME_PROPS.has(prop))
      .map(([name, prop]) => `--color-${name} → var(${prop})`);
    expect(unwritten).toEqual([]);
  });

  it("every colour property applyTheme writes has a utility to reach it", () => {
    // The reverse direction: a token nobody can name from a className is either dead weight or a
    // forgotten `@theme inline` line. Non-colour properties are excluded — they are read through
    // `var()` in arbitrary values (`rounded-[var(--radius)]`), never as a colour utility.
    const NON_COLOR =
      /^--(head|ui|mono|num|radius|radius-sm|radius-page|dot-grid|font-scale|tap-min|tg-.*|(pp|mn)-scheme)$/;
    const mapped = new Set(THEME_COLORS.values());
    // The grounds' own copies (a card's, a menu's, the hot card's) and what a look draws with (its sky, its
    // blocks, its ruled lines) are handed to the page's names, or painted, by the looks' stylesheets.
    const unreachable = [...RUNTIME_PROPS].filter(
      (p) => !NON_COLOR.test(p) && !mapped.has(p) && !LOOK_CSS.includes(`var(${p})`),
    );
    expect(unreachable).toEqual([]);
  });

  it("every generated colour utility is also declared for first paint", () => {
    // `:root` styles the frame before React's mount effect runs. A property mapped by `@theme` but
    // missing here paints as nothing until applyTheme lands.
    const unbootstrapped = [...THEME_COLORS.values()].filter((p) => !ROOT_PROPS.has(p));
    expect(unbootstrapped).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Selector validity — the same failure mode as an unknown utility, one level up.
// ---------------------------------------------------------------------------------------------
//
// A style rule whose selector list contains ONE invalid selector is discarded ENTIRELY. Not the bad
// half — the whole rule, every declaration in it, silently, with no warning from Tailwind, no build
// failure and nothing in a diff to look at. It is the token-typo bug with a bigger blast radius,
// because the selector that dies is usually not the one that was wrong.
//
// It has already happened once: `> ul:has(…):not(:has(> li:not(:has(> input))))` — a `:has()` inside
// a `:has()`, which Selectors-4 §5.1 forbids — sat beside a perfectly good class-only selector and
// took it down with it, so every note checklist quietly regained the indent the rule removes.
//
// `nwsapi` (jsdom's engine) is the arbiter rather than a regex, because "is this selector legal" is
// a parser's question. It is stricter than a regex could be and it agrees with Blink/WebKit/Gecko on
// the nesting rules that matter here. Selectors it cannot know about are excluded by construction:
// `@`-prefixed lines, Tailwind's `theme(…)`/`@apply` bodies, and anything holding a `&`.
describe("every selector in index.css is one a browser will accept", () => {
  // The selector lists of PM's own style rules. Comments are stripped first — this file is more
  // prose than CSS, and a comment's closing delimiter sitting on the line above a rule would
  // otherwise be read as part of that rule's selector. Naive brace-matching does the rest: there is
  // no string literal containing `{`, and at-rule preludes are excluded by the `@` in the class.
  const selectorLists = () => {
    const out = [];
    const bare = CSS.replace(/\/\*[\s\S]*?\*\//g, "\n");
    for (const m of bare.matchAll(/(^|[};])\s*([^{};@]+?)\s*\{/g)) {
      const prelude = m[2].trim().replace(/\s+/g, " ");
      // `&` is nesting (resolved against a parent this scan does not track), and a bare `--custom`
      // line is a property, not a rule.
      if (!prelude || prelude.includes("&") || prelude.startsWith("--")) continue;
      // A `@keyframes` stop is a percentage, not a selector — a different grammar in the same shape.
      if (/^(from|to|-?[\d.]+%)(\s*,\s*(from|to|-?[\d.]+%))*$/.test(prelude)) continue;
      if (!/[.#:[\w*]/.test(prelude[0])) continue;
      out.push(prelude);
    }
    return out;
  };

  it("parses, every one of them", async () => {
    const { JSDOM } = await import("jsdom");
    const { document } = new JSDOM("<!doctype html><div></div>").window;
    const rejected = [];
    for (const list of selectorLists()) {
      try {
        document.querySelector(list);
      } catch (e) {
        rejected.push(`${list}  →  ${e.message}`);
      }
    }
    expect(rejected).toEqual([]);
  });

  it("finds the rules it is meant to be looking at", () => {
    // Without this the scan could quietly match nothing and pass forever. The guard was written for
    // the note-only flush-checklist rule, which went with the note's rendered view (#1030); the
    // task-list rule beside it is the same kind of `:has()` selector and is still here.
    const lists = selectorLists();
    expect(lists.length).toBeGreaterThan(20);
    expect(lists.some((s) => s.includes('li:has(input[type="checkbox"])'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// A native tick box or radio button is drawn by the engine, so no class in the tree gives it an edge:
// WebKitGTK's own is 1.8:1 on a dark row. The rule in index.css draws it in `--ink4`, the edge every
// other control has (contrast.test.ts measures that token at 3:1 and over on every surface).
// ---------------------------------------------------------------------------------------------
describe("an empty native tick box or radio button has an --ink4 edge", () => {
  /** The declarations of the rule with exactly this selector. */
  const body = (selector) => {
    const at = CSS.indexOf(`${selector} {`);
    return at < 0 ? null : CSS.slice(at, CSS.indexOf("}", at));
  };

  it.each([
    [':where(input[type="checkbox"]:not(:checked, :indeterminate, :disabled))'],
    [':where(input[type="radio"]:not(:checked, :disabled))'],
  ])("%s", (selector) => {
    expect(body(selector)).toContain("outline: 1px solid var(--ink4);");
  });

  it("gives way to the focus ring, which has the higher specificity", () => {
    expect(CSS).toContain(
      ":where(a, button, input, select, textarea, summary, [tabindex]):focus-visible {",
    );
    expect(CSS).not.toMatch(/^input\[type="(checkbox|radio)"\][^{]*\{[^}]*outline/m);
  });
});

// ---------------------------------------------------------------------------------------------
// A native tick box or radio button fills with the engine's own bright blue unless told otherwise,
// and each new one had to remember the class. One rule in index.css tells them all.
// ---------------------------------------------------------------------------------------------
describe("every native tick box and radio button fills with the accent", () => {
  it("is one rule in `base`, so a class can still ask for another colour", () => {
    expect(CSS).toMatch(
      /@layer base \{\s*:where\(input\[type="checkbox"\], input\[type="radio"\]\) \{\s*accent-color: var\(--accent\);/,
    );
  });
});

// What the look sheets must leave alone for a screen's own signals to show. Here because Vitest hands
// a test inside src/ an empty string for a stylesheet.
describe("look stylesheets leave a screen's signals alone", () => {
  const read = (path) =>
    readFileSync(join(repoRoot, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const calendar = read("src/styles/calendar.css");
  /** Each rule as its selector and its declarations. */
  const rules = [...calendar.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].replace(/\s+/g, " ").trim(),
    body: m[2],
  }));
  const columns = rules.filter((r) => r.selector.includes("calendar-runway"));
  const ruleFor = (part) => rules.filter((r) => r.selector.includes(part));

  it("never recolour the edge of a Runway column that is saying Today or drop here", () => {
    for (const r of columns.filter((r) => /border(-top)?(-color)?:/.test(r.body)))
      expect(r.selector).toContain(":not(.border-accent)");
  });

  it("leave the Runway's edge widths alone", () => {
    for (const r of columns) expect(r.body).not.toMatch(/border(-width)?:\s*[\d.]+px/);
  });

  it("shade every other month where the look empties its cells", () => {
    const tint = ruleFor(".pm-cal-cell[data-tint]").find((r) => r.selector.includes("margin"));
    expect(tint?.selector).toContain('[data-system="front"]');
    expect(tint?.selector).toContain('[data-system="plain"]');
  });

  it("give see-through chips and Strip Bay's rows a hover", () => {
    expect(ruleFor('.pm-ev-chip[role="button"]:not([data-own]):hover')).toHaveLength(1);
    expect(ruleFor('.pm-ev-row[role="button"]:not([style*="background"]):hover')).toHaveLength(1);
  });

  it("paint the event fills whose contrast src/theme/contrast.test.ts measures", () => {
    for (const fill of [
      "color-mix(in oklab, var(--ev) 32%, var(--bg))",
      "color-mix(in srgb, var(--pp-bg) 45%, transparent)",
      "color-mix(in srgb, var(--pp-bg) 68%, transparent)",
      "color-mix(in srgb, var(--ink) 9%, transparent) !important",
      "color-mix(in srgb, var(--pp-ink) 6%, var(--pp-bg))",
    ])
      expect(calendar).toContain(fill);
  });

  it("style Poster's lead button by where it sits, not the popover inside the lead", () => {
    const focus = read("src/styles/focus.css");
    expect(focus).toContain(".pm-lead-action > .pm-btn:enabled");
    expect(focus).not.toMatch(/\.pm-lead\s+\.pm-btn/);
  });
});

// What WebKit draws again for nothing, on Linux with the processor. Both cost PM its smooth pointer once.
describe("what follows the pointer isn't drawn again at each step", () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const sheets = ["src/kit/looks.css", "src/styles/focus.css", "src/styles/setup.css"].map(read);
  /** Every rule whose last selector is `start`, one after another. */
  const block = (css, start) =>
    css
      .split(`\n${start} {`)
      .slice(1)
      .map((rest) => rest.slice(0, rest.indexOf("\n}")))
      .join("\n");

  it("say the still place of everything that lifts from a layer of its own", () => {
    // From no `transform` to one, the whole of it is drawn again.
    const lifts = sheets
      .slice(1)
      .flatMap((css) => [...css.matchAll(/\{([^{}]*will-change: transform;[^{}]*)\}/g)])
      .map((m) => m[1]);
    expect(lifts).toHaveLength(2);
    for (const rule of lifts) expect(rule).toContain("transform: translate(0, 0);");
  });

  it("keep the light and a click's marks on layers that stay", () => {
    expect(block(sheets[0], ".pm-glow")).toContain("will-change: transform, opacity;");
    expect(block(sheets[0], ".pm-press")).toContain("will-change: transform, opacity;");
  });

  it("paint Skylight's sky as the window's own background, and never a fixed one", () => {
    expect(block(sheets[0], ':root[data-system="sky"] .pm-shell')).toContain("var(--sky-down)");
    for (const css of [...sheets, read("mods/look.css")]) {
      expect(css).not.toMatch(/background-attachment: fixed;/);
      expect(css).not.toMatch(/\[data-system="sky"\][^{]*::before \{[^}]*position: fixed/);
    }
  });

  it("lay Skylight's sky over a grain, so that its steps show no bands", () => {
    const sky = block(sheets[0], ':root[data-system="sky"]');
    // Without `in oklab` WebKit rounds the gradient to 8 bits before the grain can strew its steps.
    expect(sky).toMatch(/--sky-down: linear-gradient\(\s*180deg in oklab,/);
    for (const i of [0, 1, 2]) expect(sky).toContain(`var(--sky${i}) 99.2%, transparent`);
    const paints = [
      block(sheets[0], ':root[data-system="sky"] .pm-shell'),
      block(read("mods/look.css"), ':root[data-system="sky"] body'),
    ];
    for (const paint of paints) {
      expect(paint.indexOf("var(--sky-down)")).toBeGreaterThan(-1);
      expect(paint.indexOf("var(--sky-grain)")).toBeGreaterThan(paint.indexOf("var(--sky-down)"));
    }
  });
});

// The light that follows the pointer (kit/lib/pointerFeedback.ts) lies over a panel and its words alike,
// unblended, so it takes from both. Measured at its middle, with the share the stylesheet gives it.
describe("words under the pointer's light clear 4.5:1", () => {
  const css = LOOK_SHEETS.find(([path]) => path === "src/kit/looks.css")[1];
  const glow = (selector) =>
    [...css.matchAll(/^(:root[^\n{]*) \{([^}]*)\}/gm)]
      .filter((m) => m[1] === selector)
      .map((m) => m[2].match(/--glow: ([^;]+);/)?.[1])
      .find(Boolean);
  const lay = (top, share, under) => under.map((x, i) => top[i] * share + x * (1 - share));
  const WHITE = [1, 1, 1];

  it("draws none in Plain or with high contrast", () => {
    expect(glow(":root")).toBe("transparent");
    expect(glow(':root[data-system="plain"]')).toBeUndefined();
    expect(glow(':root[data-contrast="high"][data-mode]')).toBe("transparent");
  });

  for (const system of SYSTEMS.filter((s) => s !== "plain"))
    for (const mode of MODES)
      it(`${system}/${mode}`, () => {
        const own = `:root[data-system="${system}"]`;
        const value = (mode === "dark" && glow(`${own}[data-mode="dark"]`)) || glow(own);
        const mixed = value.match(/^color-mix\(in oklab, var\((--[\w-]+)\) (\d+)%, transparent\)$/);
        const white = value.match(/^rgb\(255 255 255 \/ ([\d.]+)\)$/);
        const share = mixed ? Number(mixed[2]) / 100 : Number(white[1]);
        expect(share).toBeGreaterThan(0);
        for (const accent of ACCENTS[system])
          for (const colorblind of [false, true]) {
            const v = themeVars(system, mode, accent, colorblind, "aa");
            const rgb = (name) => srgbOf(labOf(v[name]));
            const light = mixed ? rgb(mixed[1]) : WHITE;
            const lit = (colour) => lumOfSrgb(lay(light, share, colour));
            for (const ground of ["--", "--pp-"]) {
              const papers = ["bg", "panel", "surface"].map((bg) => [bg, rgb(ground + bg)]);
              // Skylight's cards are panes the sky shows through, some tinted, with a sheen (tokens.ts).
              if (system === "sky" && ground === "--pp-")
                for (const sky of ["--sky0", "--sky1", "--sky2"]) {
                  const pane = lay(rgb("--pp-bg"), GLASS.pane, rgb(sky));
                  const hot = lay(rgb("--hot"), GLASS.hot, pane);
                  for (const [name, p] of [
                    ["pane", pane],
                    ["hot pane", hot],
                  ])
                    papers.push(
                      [`${name} on ${sky}`, p],
                      [`${name} on ${sky}, sheen`, lay(WHITE, GLASS.sheen[mode], p)],
                    );
                }
              for (const role of ["ink", "ink2", "ink3", "ink4", "accent-text"])
                for (const [name, paper] of papers)
                  expect(
                    contrastRatio(lit(rgb(ground + role)), lit(paper)),
                    `${accent}: ${ground}${role} on ${name}`,
                  ).toBeGreaterThanOrEqual(4.5);
            }
          }
      });
});

// ---------------------------------------------------------------------------------------------
// Rule — a mail can be read on its row's ground, and an unread one stands out from a read one.
// ---------------------------------------------------------------------------------------------

describe("the grounds of a mail's row (src/styles/shell.css)", () => {
  const css = LOOK_SHEETS.find(([path]) => path === "src/styles/shell.css")[1];
  const lay = (top, share, under) => under.map((x, i) => top[i] * share + x * (1 - share));
  const share = (pattern) => {
    const found = pattern.exec(css);
    if (!found) throw new Error(`shell.css no longer has ${pattern}`);
    return Number(found[1]);
  };
  const WHITE = [1, 1, 1];
  const white = share(/--row-unread: rgba\(255, 255, 255, ([\d.]+)\)/);
  const stepBack = share(/--row-read: color-mix\(in srgb, var\(--ink\) (\d+)%/) / 100;
  const lift = share(/--row-unread: color-mix\(in srgb, var\(--ink\) (\d+)%/) / 100;
  const shine = share(/--row-unread: rgb\(255 255 255 \/ (\d+)%\)/) / 100;
  const shade = share(/--row-read: rgb\(0 0 0 \/ (\d+)%\)/) / 100;

  /** Skylight's pane under mail, as the sky shows through it: what it is mixed into, its inks and its grounds. */
  const SKY = {
    into: {
      light: /\.pm-mail-pane \{\s*--mail-into: (#\w+)/,
      dark: /\[data-mode="dark"\] \.pm-mail-pane \{\s*--mail-into: (#\w+)/,
    },
    card: share(/var\(--pp-bg\) (\d+)%, var\(--mail-into\)/) / 100,
    solid: share(/--mail-solid: (\d+)%/) / 100,
    hover: [...css.matchAll(/--surface: color-mix\(in srgb, var\(--pp-ink\) (\d+)%/g)].map(
      (m) => Number(m[1]) / 100,
    ),
    ink2: share(/--ink2: color-mix\(in srgb, var\(--pp-ink\) (\d+)%/) / 100,
    ink3: share(/--ink3: color-mix\(in srgb, var\(--pp-ink\) (\d+)%/) / 100,
    ink4: share(/--ink4: color-mix\(in srgb, var\(--pp-ink\) (\d+)%/) / 100,
  };
  const into = (mode) => {
    const hex = SKY.into[mode].exec(css)[1];
    return srgbOf(labOf(hex.length === 4 ? hex.replace(/\w/g, "$&$&") : hex));
  };

  /** Every ink and ground a row has in a look, once for each part of the sky that may lie behind it. */
  function rows(system, mode, accent, contrast, colorblind) {
    const v = themeVars(system, mode, accent, colorblind, contrast);
    const rgb = (name) => srgbOf(labOf(v[name]));
    const own = system === "sky" || system === "strip" ? "--pp-" : "--";
    const inks = Object.fromEntries(
      ["ink", "ink2", "ink3", "ink4", "accent-text"].map((role) => [role, rgb(own + role)]),
    );
    let papers = [rgb(`${own}bg`)];
    let hover = rgb(`${own}surface`);
    if (system === "sky") {
      const ground = into(mode);
      const solid = contrast === "high" ? 1 : SKY.solid;
      papers = ["--sky0", "--sky1", "--sky2"].map((sky) =>
        lay(lay(rgb("--pp-bg"), SKY.card, ground), solid, rgb(sky)),
      );
      hover = lay(inks.ink, SKY.hover[mode === "light" ? 0 : 1], ground);
      if (contrast !== "high")
        for (const role of ["ink2", "ink3", "ink4"]) inks[role] = lay(inks.ink, SKY[role], ground);
    }
    return papers.map((pane) => {
      const open = lay(rgb(`${own}accent`), mode === "light" ? 0.12 : 0.16, pane);
      if (system === "strip")
        return {
          inks,
          pane,
          hover,
          open,
          unread: lay(WHITE, shine, pane),
          read: lay([0, 0, 0], shade, pane),
        };
      return mode === "dark"
        ? { inks, pane, hover, open, unread: lay(inks.ink, lift, pane), read: pane }
        : {
            inks,
            pane,
            hover,
            open,
            unread: lay(WHITE, white, pane),
            read: lay(inks.ink, stepBack, pane),
          };
    });
  }

  const between = (a, b) => contrastRatio(lumOfSrgb(a), lumOfSrgb(b));
  for (const system of SYSTEMS)
    for (const mode of MODES)
      it(`${system}/${mode}`, () => {
        for (const accent of ACCENTS[system])
          for (const contrast of ["aa", "high"])
            for (const colorblind of [false, true])
              for (const row of rows(system, mode, accent, contrast, colorblind)) {
                const at = `${accent}, ${contrast}`;
                for (const ground of ["pane", "unread", "read", "open", "hover"])
                  for (const role of ["ink", "ink2", "ink3", "accent-text"]) {
                    // The open row draws its third ink as the second (`--ink3: var(--ink2)`).
                    if (ground === "open" && role === "ink3" && system !== "strip") continue;
                    expect
                      .soft(between(row.inks[role], row[ground]), `${at}: ${role} on ${ground}`)
                      .toBeGreaterThanOrEqual(4.5);
                  }
                expect
                  .soft(between(row.inks.ink4, row.pane), `${at}: ink4 on the pane`)
                  .toBeGreaterThanOrEqual(4.5);
                // The words of an unread mail jump out, and those of a read one step back, also where the
                // look's font has no bold.
                const loud = between(row.inks.ink, row.unread);
                expect.soft(loud, `${at}: an unread subject`).toBeGreaterThanOrEqual(7);
                expect
                  .soft(between(row.inks.ink, row.inks.ink2), `${at}: read words step back`)
                  .toBeGreaterThanOrEqual(contrast === "high" ? 1 : 1.2);
                expect
                  .soft(between(row.unread, row.read), `${at}: the two grounds`)
                  .toBeGreaterThanOrEqual(1.08);
              }
      });
});
