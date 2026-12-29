<!-- SPDX-FileCopyrightText: 2026 Bobby Yu -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# PM design system

PM is a local-first desktop app (Tauri, React, TypeScript). This folder describes its visual design,
not its features.

- [`DESIGN_TOKENS.md`](DESIGN_TOKENS.md): the axes, how colours and tokens are worked out, class
  hooks, component rules, how to add a look, and the tests.
- This file: what each look and surface is for.
- [`AGENTS.md`](../AGENTS.md#design-system-v2): the working rules, in context on every task.

## The rules that come first

1. **Design never owns behaviour.** Style component types through tokens and primitives, so a
   feature added later looks right for free. Where design and behaviour conflict, behaviour wins.
2. **No placeholder content.** Every surface shows real data and has a real empty and loading state.
3. **No secrets or personal data.** The repository is public. Keys live in the OS keychain.
4. **Dates render `DD-MM-YYYY`**, dropping `-YYYY` in the current year (`21-06`, `21-06-2027`).
   `src/kit/lib/format.ts`.
5. **Say less on the page.** One short line under a control; the rest behind **?** or a fold.
6. **Never rest meaning on colour alone.** A status is a shape and a word.

## The looks

A look is corners, type, background and motion together. Each has three colour schemes in light and
dark, and one "hot" colour saved for the project that needs you.

| Look | Intent | Schemes |
|------|--------|---------|
| **Daybook** (default) | A desk diary: a rounded page with a dot grid, the current tab part of the sheet, one highlighter | Ink, Moss, Plum |
| **Front Page** | A newspaper: rules not boxes, serif headlines, the lead story first, a red underline for where you are | Newsprint, Cobalt, Bottle |
| **Strip Bay** | A control tower: square paper strips in a rack, close together, a coloured end on each | Tower, Radar, Lamplight |
| **Skylight** | Clear glass under one still sky: a lit rim, a sheen, the sky showing through. Only menus blur what is behind them, because a blur costs smooth scrolling | Clear, Overcast, Desert |
| **Plain** | Only type: size and weight say what matters, one dot of colour says what is due. No levels | Eigengrau, Fog, Chalk |
| **Poster** | Flat colour blocks, wide heavy headings, status shapes at full size | Lido, Market, Metro |
| **Margin** | Lined paper, handwriting, a red margin line and a pen's marks; menus are sticky notes | Exercise, Legal, Pencil |

The level (Glance, Day, Everything) shows and hides detail in any look but Plain, without moving
things. A person can also choose the font, corners and motion over the look's own.

## The surfaces

One markup, dressed by each look (`src/styles/`). A look repaints; where things are and what they do
belong to the surface.

| Surface | Intent |
|---------|--------|
| **Window and sidebar** | Where you are, always plain to see. The look marks the current tab |
| **Focus** | First the one thing that needs you, in a line, then the box to type in, then every project with one honest status. Glance shows only the first two; Everything lays projects out as a table where there is room |
| **Project page** | Its files and facts beside its own chat |
| **Chat** | The person's words and PM's answer told apart at a glance; one message box holding its buttons |
| **Documents, Review, Teach** | A name, one line and the screen's buttons, then rows. Review asks before anything is changed |
| **Calendar** | The period is the headline. Grids, agenda, year and Runway keep the same places in every look; a table of text can stand in for the grid. An event keeps its calendar's colour |
| **People** | A list and one record |
| **Settings** | A dialog filling the window: groups, then their sections, then the open one beside them. Board, the other layout, puts a group's sections side by side as panels. Looks are picked beside an example page |
| **Setup** | A few steps with pictures before words; the look step shows an example Focus page. A choice is a card or chip, ringed and ticked when chosen |
| **Dialogs, menus, command palette** | Made of the look's card, so their words stay readable |

## Shared states

- **Loading:** skeleton shimmer, a spinner or a caret, still under reduced motion.
- **Empty:** a calm line that says what goes here.
- **Approval:** anything with a side effect shows what it will do and waits. Nothing acts without
  you.
- **Permission:** what is asked for and why, before it is granted.

## History worth keeping

The design began as a brief written against an HTML prototype with three looks (Editorial, Slate,
Terminal). The prototype and its runtime were removed: it had gone stale, and the generated runtime
could not be licensed in this AGPL repository because its source was not available. Seven looks have
since replaced the three; stored choices map over on first read. Voice input was removed, so there is
no microphone glyph to recreate. There are no raster brand assets.
