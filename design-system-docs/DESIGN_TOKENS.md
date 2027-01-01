<!-- SPDX-FileCopyrightText: 2026 Bobby Yu -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# PM design tokens

How the design is built. What each look and surface is for is in [`README.md`](README.md).
The code is the source of truth for every number; this file says how the numbers are used.

| What | Where |
|------|-------|
| Axes, fonts, corners, status hues | `src/kit/design/profiles.ts` |
| Each look's colour schemes | `src/kit/design/looks.ts` |
| A row turned into tokens, `applyTheme` | `src/kit/design/tokens.ts` |
| Colour maths | `src/kit/design/oklab.ts` |
| State, persistence, legacy values | `src/kit/theme.tsx` |
| What isn't a token | `src/kit/looks.css`, `src/styles/*.css` |
| Fonts bundled | `src/theme/fonts.ts`, `mods/fonts.ts` |
| First paint | `src/index.css`, `mods/look.css` |

`src/theme/*` re-exports the kit's design files, so older imports still work.

---

## 1. The axes

| Axis | Values (first is the default) | Notes |
|------|-------------------------------|-------|
| Look (`system`) | `daybook`, `front`, `strip`, `sky`, `plain`, `poster`, `margin` | Shown by the names in `LOOK_NAMES` |
| Colour scheme (`accent`) | three per look, the first its default | The name `accent` is kept from when it was one colour |
| Mode | `system`, `light`, `dark`, `auto` | `resolveMode.ts` turns this into `light` or `dark`; `auto` is sunrise and sunset, worked out offline |
| Level (`depth`) | `standard`, `min`, `power` | See "Level names" |
| Font | `theme`, `serif`, `mono`, `system`, `atkinson` | `theme` keeps the look's own |
| Corners | `theme`, `square`, `soft`, `round` | `theme` keeps the look's own |
| Motion | `full`, `calm`, `off` | See section 9 |
| Dots | `medium`, `small`, `large`, `xlarge`, `huge` | Daybook only: `--dot-grid`, how far apart the page's dots are |
| Dot size | `fine`, `medium`, `big`, `huge` | Daybook only: `--dot-radius`, how big each dot is |
| Text size | `small`, `default`, `large`, `xlarge` | 0.9, 1, 1.15, 1.3 on the root font size |
| Density | `standard`, `comfortable` | 24px and 44px target floor |
| Contrast | `aa`, `high` | `high` also draws the edges a look leaves out (the High contrast block in `looks.css`) |
| Colour-blind safe | off, on | Swaps status and calendar hues |

The preference is stored, never the resolved mode. It lives in localStorage (read synchronously, so
the first paint is themed) and is mirrored to the `appearance` row of the settings table so it
travels with the data folder. A value no longer offered falls back to the default on the next read.
The looks from before map over (`LEGACY_SYSTEMS`): `editorial` to `front`, `slate` to `daybook`,
`terminal` to `strip`. Someone who wore `terminal` also keeps the Calendar's table of text, which is
now a choice of its own in any look (`keepTerminalsTable`).

### Level names

The ids are `min`, `standard`, `power`; people see **Glance**, **Day**, **Everything**. A level shows
and hides detail and never moves things. Gate optional content with `useDepth()` (`minimal`,
`showMeta`, `showPower`). Plain has no levels (`hasLevels` is false) and draws Day; the picked level
is kept for the next look.

---

## 2. From a row to tokens

A look's row in `SCHEMES[look][scheme][mode]` holds only what a designer picks, each as
`[lightness, chroma, hue]` in OKLCH: `ground`, `side`, `card`, `ink`, `accent`, `hot`, and where
needed `cardInk`, `ruled`, `margin`, `hole`, `sky` (three stops) and `blocks` (five). `themeVars(system,
mode, scheme, colorblind, contrast)` works out everything else. `lchHex` fits a colour into sRGB by
giving up chroma, never lightness or hue.

### Legibility rules

`legible(colour, grounds, min)` moves a text colour in lightness only, and only as far as needed for
`min` contrast on every ground listed (black or white if it never gets there).

| Token | Rule at `aa` | At `high` |
|-------|--------------|-----------|
| `ink` | 9:1 on ground, side and sky | same |
| `cardInk` | taken as written; without one, `ink` at 9:1 on the card | same |
| `accent` (fill) | 4.7:1 | 7:1 |
| `accent-text` | 4.9:1, also on a 22% tint of itself | 7:1 |
| `hot-text` | 4.9:1 | 7:1 |
| `st-*` | 4.9:1, also on a 22% tint of itself | 7:1 |
| `accent-ink`, `hot-ink`, `block*-ink` | whichever of near-black and white reads better | same |

In light mode a status hue also starts no lighter than 0.52. `accent-soft` is the fill colour at 0.12
(light) or 0.16 (dark).

### The ramp

Each neutral below `ink` is the ground with some of the ink in it. `t` is the share of ground let in,
`min` the contrast it must keep on every ground it can sit on. Where both can't be had, `min` wins
and less ground is let in (`soften`).

| Role | `aa` t / min | `high` t / min |
|------|--------------|----------------|
| `ink2` | 0.16 / 7 | 0.06 / 9 |
| `ink3` | 0.30 / 5.4 | 0.18 / 7.1 |
| `ink4` | 0.42 / 4.7 | 0.30 / 5.6 |
| `faint` | 0.62 / 1.6 | 0.50 / 4.6 |
| `border` | 0.85 / 1 | 0.60 / 3.1 |
| `border2` | 0.76 / 1 | 0.54 / 3.4 |
| `rule` | 0.89 / 1 | 0.80 / 1 |

`faint` is decorative or disabled only. At `aa` it has almost no floor on purpose, so no text a
person must read may wear it. The text ramp stops at `ink4`.

### The surface step

`bg` is `ground` and `panel` is `side`. `surface`, a raised area on the page, is the look's `card`
when there is no `cardInk`, the page's ink reads on it at 9:1 and it differs from the ground by at
least 1.04:1. Otherwise it is a step off the ground in the side's tone: in light mode the lower of
`side` lightness less 0.015 and `ground` less 0.045; in dark the higher of the two plus 0.04; chroma
the side's times 1.1.

### Grounds: `pp`, `mn`, `hc`

Besides the page's names there are three more sets, so words stay readable on anything that isn't
the page. A class in `looks.css` hands a set to the page's names for everything inside, so
`text-ink3` or `border-border` is right there without the component knowing.

| Set | Class | What it is |
|-----|-------|------------|
| `--pp-*` | `.pm-paper` (and `.pm-card` in Strip Bay, Skylight, Poster) | The look's card. Margin uses another sheet of the page, not the sticky note |
| `--mn-*` | `.pm-menu` | The card, except Poster (its second block, deepened or paled until words hold 9:1, with the words doing the accent's work) |
| `--hc-*` | `.pm-hot` | The one thing that needs you: ground `hot`, words picked against it. Its statuses and accent are all the ink |

`pp` and `mn` have ramp, status, accent and `scheme` tokens; `hc` has the ramp, and `looks.css`
fills the rest from it. A pale card in a dark look is treated as light (`--pp-scheme`).

### Blocks, sky and paper

- **Blocks** (Poster): `--block0` to `--block4`, each with `--block*-ink`, in the order needs you,
  main, take a look, quick win, on track. Other looks set them to `surface` and `ink`.
- **Sky** (Skylight): `--sky0` to `--sky2`, top to bottom. They count as grounds for the page's
  words, and card panes (the sky mixed 78% towards the card) count for the card's. Other looks set
  them to `bg`.
- **Paper** (Margin): `--ruled`, `--margin-line`, `--hole`. Transparent elsewhere.

Every look sets every name, so nothing is left over from the look before (`tokens.test.ts`, which
also keeps the count under the 200 a mod's frame accepts).

---

## 3. Fonts and corners

| Look | Headings (`--head`) | Text (`--ui`) | Numbers (`--num`) | Code (`--mono`) |
|------|---------------------|---------------|-------------------|-----------------|
| Daybook | Familjen Grotesk | Figtree | Figtree | JetBrains Mono |
| Front Page | Newsreader | Libre Franklin | Libre Franklin | JetBrains Mono |
| Strip Bay | IBM Plex Sans Condensed | IBM Plex Sans Condensed | IBM Plex Mono | IBM Plex Mono |
| Skylight | Hanken Grotesk | Hanken Grotesk | Hanken Grotesk | JetBrains Mono |
| Plain | Instrument Sans | Instrument Sans | Instrument Sans | JetBrains Mono |
| Poster | Archivo | Archivo | Archivo | JetBrains Mono |
| Margin | Kalam | Kalam | Kalam | JetBrains Mono |

Times, dates and counts use `font-num`. `font-mono` is only for code, keys, paths and ids. A chosen
font replaces `--ui`, `--head` and `--num`, not `--mono`. Atkinson Hyperlegible is the legible
choice. All faces are bundled (`src/theme/fonts.ts`), never fetched from a CDN. Margin also sets
`--look-scale: 1.1` because the handwriting runs small.

| Look | `--radius` | `--radius-sm` | `--radius-page` |
|------|-----------|---------------|-----------------|
| Daybook | 16px | 10px | 28px |
| Front Page | 0 | 0 | 0 |
| Strip Bay | 3px | 2px | 4px |
| Skylight | 24px | 14px | 28px |
| Plain | 0 | 0 | 0 |
| Poster | 6px | 6px | 8px |
| Margin | 10px | 4px | 10px |
| Choice `square` | 0 | 0 | 0 |
| Choice `soft` | 10px | 6px | 14px |
| Choice `round` | 22px | 14px | 28px |

Some looks shape things further in CSS (Skylight's pills, Margin's hand-drawn edges). A person's
own corners win over all of it (the last rule before Motion in `looks.css`).

---

## 4. Status colours and marks

`STATUS` holds a hue, chroma and starting lightness per status and mode; `themeVars` adjusts the
lightness to the rules above. They are the same in every look, so red always means due, and are
never the scheme's accent or hot colour. `STATUS_CVD` is the Okabe and Ito based set for the
colour-blind setting.

A status is always **a shape and a word**, the same shape in every look, so nothing rests on telling
two hues apart (`StatusBadge`, `StatusMark`):

| Token | Word | Shape |
|-------|------|-------|
| `--st-due` | Due soon | filled circle |
| `--st-blocked` | Blocked | square struck through |
| `--st-quick` | Quick win | filled diamond |
| `--st-look` | Take a look | ring with a dot |
| `--st-track` | On track | empty ring |
| `--st-part` | (part of) | no project status uses it |

The status tokens are also text colours (errors, callouts). Tone recipes are in `src/kit/ui/tone.ts`.

Colours outside the tokens, each on purpose: the calendar's per-calendar hues
(`src/theme/sourcePalette.ts`: six hues at a strength set per look, less any near the scheme's
accent, or the Okabe and Ito set), the colours Google allows on one event
(`src/theme/eventPalette.ts`), the Map mod's node categories (`mods/atlas.map/src/palette.ts`), the
scrim, and macOS's window controls.

---

## 5. Colour maths

`oklabLCH` (hex to OKLCH), `lchHex` (back, fitting sRGB), `hexContrast` (WCAG 2), `mixHex` and
`legible` are in `src/kit/design/oklab.ts`. The matrix constants are the standard OKLab ones; don't
"simplify" them.

---

## 6. `themeVars`, `applyTheme` and the hooks

Components read only `var(--…)` or the Tailwind utilities mapped to them in `src/index.css`
(`@theme inline`), never a hex literal.

### Role list

| Group | Tokens |
|-------|--------|
| Neutrals | `--bg --panel --surface --border --border2 --rule --ink --ink2 --ink3 --ink4 --faint` |
| Accent | `--accent --accent-text --accent-ink --accent-soft` |
| Hot | `--hot --hot-ink --hot-text --hot-soft` |
| Status | `--st-due --st-blocked --st-quick --st-look --st-part --st-track` |
| Warning box | `--alert --alert-edge --alert-ink` |
| Grounds | `--pp-* --mn-* --hc-*` |
| Look extras | `--block0..4 --block0..4-ink --sky0..2 --ruled --margin-line --hole` |
| Type and shape | `--head --ui --mono --num --radius --radius-sm --radius-page` |
| Daybook's page | `--dot-grid` |
| Sizing | `--font-scale --tap-min --tg-track-h --tg-track-w --tg-knob --tg-on` |
| Fixed | `--scrim` (`rgba(8, 6, 4, 0.5)`), `--mac-*` |

Use: fill, dot or border is `--accent`; coloured text is `--accent-text`; words on an accent fill are
`--accent-ink`; a tint behind something is `--accent-soft`. Hot follows the same pattern and is
saved for the one thing that needs you.

### What `applyTheme` stamps on `<html>`

The tokens, `color-scheme`, `data-system`, `data-mode`, `data-depth`, and with accessibility
settings `data-corners`, `data-font`, `data-motion`, `data-density`, `data-contrast` and `data-reduced-motion="on"`
(motion off). A person's font and corners are written after the look's tokens, so they win.

### Class hooks

A component wears a class; the look dresses it. It never asks which look is on to pick a colour or a
corner. These rules are unlayered, so they beat a Tailwind utility on the same element.

| Class | For |
|-------|-----|
| `pm-shell`, `pm-titlebar`, `pm-app`, `pm-page`, `pm-side` | The window: its backdrop, title bar, main area, page and sidebar |
| `pm-nav` | A sidebar or rail tab; the look marks the current one |
| `pm-btn` (with `data-variant`), `pm-icon-btn`, `pm-split-main` | Buttons |
| `pm-seg` | Segmented control |
| `pm-input`, `pm-search`, `pm-toggle`, `pm-toggle-knob`, `pm-check` | Fields and switches |
| `pm-card` | A card |
| `pm-paper`, `pm-hot` | Takes the card's ground; takes the hot ground |
| `pm-menu`, `pm-menu-row`, `pm-dialog` | Floating surfaces |
| `pm-h1`, `pm-h2`, `pm-h3` | Headings |
| `pm-sec`, `pm-rows`, `pm-ruled` | A section, a list of rows, rows on Margin's 2rem lines |
| `pm-badge` | A status badge |
| `pm-lead-*`, `pm-proj-*`, `pm-cal-*`, `pm-ev-*`, `pm-said`, `pm-answer`, `pm-turn`, `pm-people-*` | One surface's parts, dressed in `src/styles/` |

### Headings

`pm-h1` names a page (1.625rem, 700), `pm-h2` a section (1.0625rem, 600), `pm-h3` a group, all in
`--head`. Each look sets its own sizes and weights in `looks.css`: Front Page's are large serif,
Plain's small and light, Margin's larger handwriting. Don't size a heading on the instance.

### First paint

The `:root` blocks at the top of `src/index.css` style the frame before React mounts. They must
equal `themeVars("daybook", "light" | "dark", "ink")`, the default look in the computer's own mode.
`mods/look.css` holds the same values in OKLCH for a mod that has not heard from PM. Change the
default look or its row and you change both by hand: tests check the names, not the values.

### Mods

A sealed frame cannot use PM's CSS or fonts, so it gets the look like this:

1. `theme.get` and `theme.changed` send `vars` (every custom property on PM's root) and the axes
   (`system`, `mode`, `accent`, `colorblind`, `depth`, `reduceMotion`). What the person chose over
   the look travels as `--pm-motion`, `--pm-corners`, `--pm-font` and `--pm-contrast`
   (`src/components/mods/modTheme.ts`).
2. The mod sets them on its root and stamps the same `data-*` hooks.
3. First-party mods bundle `src/kit/looks.css` (less the rules drawing with `data:` URLs),
   `mods/look.css`, the faces in `mods/fonts.ts`, and `mods/look.ts`, which also works out missing
   variables for an older PM.

### Skylight's glass

`looks.css` sets `--glass` (a pane), `--glass-side`, `--glass-float` (a menu) and `--glass-drop` (the
chosen tab or segment), with `--glass-shadow`, `-low` and `-high` for the rim and shadow. How much sky
shows is in `GLASS` (`src/kit/design/tokens.ts`), because the inks are worked out against it: change a
share in both places, and `scripts/design-tokens.test.mjs` checks that they agree. Only what floats
over other things has a blur. High contrast, and a computer set to less transparency, make it solid.

---

## 7. Component rules

Apply them to the type, never to one instance.

**Control edges.** A control marked out by its edge (field, select, secondary button, chip, switch,
segmented group) uses `1px` of `--ink4`, because it owes 3:1 (WCAG 1.4.11) and `--border2` does not
give it at `aa`. Focus is `--accent-text` (never `--accent`, which can be pale). Disabled edges
recede to `--border2`. Cards, dialogs and popovers are not controls and keep `--border` or
`--border2`.

- **Button** (`primary`, `secondary`, `tertiary`, `danger`; sizes `xs`, `sm`, `md`, `lg`, `bar`).
  Primary is an accent fill with `--accent-ink`; secondary has the control edge; tertiary is text
  only; danger is a `--st-due` tint. Disabled swaps colour (`--surface`, `--faint`) with no opacity.
  `bar` matches a segmented control's height beside it. Some looks redraw primary (ink, or a block).
- **Callout.** `danger` is the same red box in every look, scheme and palette (`--alert`, its edge and its
  words), light or dark with the ground it is on. It is for what matters: something failed, can't be
  undone, loses data, or goes out of this computer. `warning` and `info` are calm tints of `--st-look` and
  `--accent`, for what is only worth knowing.
- **Switch.** On: `--accent` track, `--accent-ink` knob. Off: `--surface` track, `--ink4` knob. The
  outline is an inset shadow of `--ink4` in both states, never a border, which would shrink the
  knob's surround. A part whose ground changes with state picks its token with it.
- **Segmented control.** Group edge `--ink4`; chosen segment is accent filled with an inset `--ink4`
  rim, and heavier. Looks may mark it with a tab, underline or block instead.
- **Chip-row field.** `CHIP_INPUT` (`src/components/ui/chipInput.ts`): the control edge, the height of
  the chips beside it.
- **Card.** `pm-card`: `--surface`, `--border`, `--radius` before the look dresses it.
  `variant="rule"` is a rule above in every look.
- **Nav item.** `pm-nav` with `aria-current="page"`. The look marks it.
- **Modal.** `--scrim`, `pm-dialog pm-paper`; `Esc` and a scrim click close.
- **Skeleton.** A `--surface`, `--border`, `--surface` sweep, 1.4s.
- **Targets** are floored by `--tap-min`.

**`?`, fold or visible.** At most one short line under a control.

- `Explain` (the **?** button and popover): what it is, how it works, why.
- `SectionInfo` (a fold, closed at every level): the same kind of thing when it needs room.
- On the page, never folded: a live status, why a control is dead, a cost, where data goes, and
  anything that can't be undone.

---

## 8. Type and size

Sizes are in rem, so Text size and `--look-scale` grow everything together. Headings are in section
6. Body and control text is mostly 0.875rem, meta 0.75rem. Weekday names and labels read as words,
not capitals.

## 9. Motion

| `data-motion` | What moves |
|---------------|-----------|
| `full` | Everything, including each look's own entrance |
| `calm` | Only what says something happened: spinner, shimmer, caret, fade-up, fold |
| `off` | Nothing |

- Keyframes are declared under `prefers-reduced-motion: no-preference`, so the computer's own
  setting always counts.
- A look's flourish applies only under `data-motion="full"`: one short entrance on what has just
  appeared. Menus open in the look's manner, and Focus has one per look (`focus.css`): Daybook's
  highlighter, Front Page's rule, Strip Bay's strip, Skylight's sun, Plain's dot, Poster's block and
  Margin's pen. Something that slides in comes from the left, or the page gains a sideways scrollbar.
- `off` also stamps `data-reduced-motion="on"`, which cuts all durations to nothing.
- JavaScript asks `prefersReducedMotion()` or `scrollBehavior()` (`src/kit/design/motion.ts`); CSS
  can't stop an explicit smooth scroll.
- View fade-up is 0.25s with a 4px rise.
- The pointer is answered only under `full`: `--press` is how a look's buttons move under a press, and
  `--glow` the light that follows the pointer over a panel. `src/kit/lib/pointerFeedback.ts` places
  that light (`.pm-glow`) and the mark a click leaves (`.pm-press`); neither takes a click.

---

## 10. Adding to the design

### A colour scheme

1. Add a row (light and dark) under the look in `SCHEMES`, `looks.ts`. Put it first only if it is
   to be the default.
2. Add its name to `SCHEME_NAMES`. Never rename an id: it is stored on people's computers.
3. Run the tests below. `contrast.test.ts` sweeps it automatically. Look at it in both modes: check
   `surface` can be told from `bg`, and that `hot` and `accent` differ from the status colours.

Three per look is the pattern; the pickers read the table.

### A look

1. Add the id to `System`, `SYSTEMS` and `LOOK_NAMES` in `profiles.ts`.
2. Add its `FONTS` and `RADII`, and its strength in `CHROMA` in `sourcePalette.ts`.
3. Add its schemes to `looks.ts` and names to `SCHEME_NAMES`.
4. Bundle any new face in `src/theme/fonts.ts` and `mods/fonts.ts`, check its licence passes
   `scripts/check-npm-licenses.mjs`, and regenerate the notices.
5. Dress it: a block in `looks.css` (nav, segmented control, card, menu, headings, menu entrance)
   and, where a surface needs it, in `src/styles/*.css`. Paint only where layout is the surface's own.
6. Draw its preview on the picker's card (`setup.css`, `LookPicker.tsx`).
7. Check every class hook, `.pm-paper`/`.pm-hot` grounds, chosen corners and fonts, `calm` and `off`,
   Comfortable density and the largest text.
8. Run the tests, and rebuild the Map mod (its pinned bundle hashes include the looks).

A look never hides, moves or changes what a control does. If it has to, it is the wrong look.

---

## 11. Tests that guard this

| Test | Holds |
|------|-------|
| `src/theme/contrast.test.ts` | Every look, scheme, mode and contrast level: text, grounds, tints and control edges |
| `src/theme/designGuards.test.ts` | `faint` allow-list, `--ink4` control edges, chip fields, dialog names, labels, section heads |
| `scripts/design-tokens.test.mjs` | Every colour utility and `var(--…)` names something real; `:root`, `@theme` and `themeVars` agree on names; tick boxes |
| `src/kit/design/tokens.test.ts` | `applyTheme`: accessibility axes, corners, the same names in every look |
| `src/kit/design/motion.test.ts` | The reduced-motion signal |
| `src/kit/theme.test.tsx`, `src/theme/ThemeContext.test.ts` | Persistence, legacy values, levels |
| `src/theme/palettes.test.ts`, `eventPalette.test.ts` | Calendar and mod colours |
| `src/kit/ui/*.test.tsx` | Button heights, switch parts, segmented control |
| `mods/look.test.ts` | Variables worked out for an older PM |
| `scripts/mods-build.test.mjs` | Mod bundles: no `data:` rules, pinned hashes |
