// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Token-driven button (DESIGN_TOKENS.md §7). Four variants × five sizes; the terminal System wraps
// the label in brackets and forces mono. Never style a button instance directly — use this.

import type { ComponentPropsWithRef, ReactNode } from "react";
import { useTheme } from "../theme";
import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "tertiary" | "danger";
export type ButtonSize = "xs" | "sm" | "md" | "lg" | "bar";

// Hover/active are gated to :enabled so a disabled button never reacts to the pointer, which
// together with `disabled:cursor-not-allowed` and the colour swap below reads as unmistakably
// inert. The colour swap is the whole signal and it is a large one: primary/danger lose their
// accent fill to `disabled:bg-surface` (the cue DESIGN_TOKENS.md §7 names), and every variant
// drops its label to `faint` — a three-tier step down from ink2's 7.7-11.3:1.
//
// There used to be a `disabled:opacity-40` here as well. Two dimming mechanisms multiplied:
// because `opacity` on the button creates a group, the label AND its fill composited toward the
// background together, landing the label at 1.16-1.42:1 against its own fill in every theme.
// DESIGN_TOKENS.md:222 specifies the disabled state as a colour change with no alpha; the alpha
// was added in #181 to fix the opposite complaint (a disabled secondary looked enabled) and
// over-corrected. designGuards.test.ts already recorded the consequence — "no token choice makes
// the drawn colour compliant there anyway" — which is true only while the alpha is applied.
// One mechanism, so the token decides the contrast and can be reasoned about.
const VARIANT: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-accent-ink font-semibold enabled:hover:brightness-105 enabled:active:brightness-95 disabled:bg-surface disabled:text-faint",
  secondary:
    // Edge `--ink4`, not `--border2` (1.33-1.84:1 at the default Contrast): a secondary button is
    // marked out by its edge alone, so it owes 3:1 (WCAG 1.4.11). Disabled recedes to `--border2`.
    "bg-transparent text-ink2 border border-ink4 enabled:hover:bg-surface disabled:border-border2 disabled:text-faint",
  tertiary: "bg-transparent text-ink4 enabled:hover:text-ink2 disabled:text-faint",
  // Destructive — the confirm on a delete/reset/wipe. Five call sites had hand-tinted a
  // `variant="primary"` with an inline `--st-due` mix, which is the same drift `Callout` exists to
  // end; this is where that recipe lives now. The percentages ARE `tone.ts`'s `TONE_MIX.fill` /
  // `.fillHover` / `.fillText` and `Button.test.tsx` asserts they still match — they are spelled literally here
  // because Tailwind extracts class names by scanning source text, so an interpolated arbitrary
  // value would compile to no CSS at all. Brightness is the wrong hover step for a translucent
  // tint (it barely moves), so the mix deepens instead.
  danger:
    "bg-[color-mix(in_oklab,var(--st-due)_15%,transparent)] [color:color-mix(in_oklab,var(--st-due)_60%,var(--ink))] font-semibold enabled:hover:bg-[color-mix(in_oklab,var(--st-due)_24%,transparent)] enabled:active:brightness-95 disabled:bg-surface disabled:text-faint",
};

// SWAP the size classes, never layer them. `cn()` is a plain joiner, so emitting the base `px-3`
// AND a call site's `px-2` leaves the winner to stylesheet order — and Tailwind emits spacing
// ASCENDING, so the base wins and the call site's smaller value is dead. That is not a theory: 49
// of the 50 sites that passed sizing utilities were rendering at default padding, with only their
// `text-*` taking effect (font sizes are emitted alphabetically, so `text-xs` beats `text-sm`).
// Every compact button in PM was therefore a full-size box with shrunken type. Same hazard, same
// fix as `Select`'s `compact`.
//
// The height floor (`min-h`) is part of each size for the same reason: a size with a different floor
// (`bar`) could not otherwise swap it, and two `min-h` classes would leave the winner to stylesheet
// order. Every entry therefore carries exactly one. The width floor is the same for all, so it stays
// in the base.
const SIZE: Record<ButtonSize, string> = {
  // Dense steppers and micro toolbar chips. --tap-min still floors the box to 24px, so xs and sm
  // render the same HEIGHT at Standard density and differ only in horizontal padding.
  xs: "min-h-[var(--tap-min,24px)] px-1.5 py-0.5 text-xs",
  // Byte-identical to Select's `compact`, so a Button lines up beside one. Button.test.tsx pins it.
  sm: "min-h-[var(--tap-min,24px)] px-2 py-1 text-xs",
  // Today's base, verbatim — every unannotated call site is untouched by the seam landing.
  md: "min-h-[var(--tap-min,24px)] px-3 py-1.5 text-sm",
  // Matches Input's own px-4 py-2, for a control paired with a full-size field.
  lg: "min-h-[var(--tap-min,24px)] px-4 py-2 text-sm",
  // The height of a SegmentedControl, for a control that sits in a row with one (the Calendar
  // header's). A segmented control is its 1px border x2 + p-0.5 + an item of max(--tap-min, py-1 +
  // 1rem), so it stands 2px + 0.25rem + max(tap, 1.5rem) tall. The floor below is exactly that, so
  // the height does not depend on what is inside: a text label (py-1.5 + a 1rem line + a secondary's
  // 2px border) lands on it, and an icon-only button (a 0.875rem glyph, shorter than a line) and a
  // borderless one are lifted to it. Button.test.tsx pins it to SegmentedControl's own classes.
  bar: "min-h-[calc(max(var(--tap-min,24px),1.5rem)_+_0.25rem_+_2px)] px-2.5 py-1.5 text-xs",
};

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children?: ReactNode;
}

export function Button({
  variant = "secondary",
  // `size` MUST stay destructured: <button> has no `size` attribute (only input/select do), so
  // TypeScript would not catch it landing in `...rest` and React would emit it to the DOM.
  size = "md",
  className,
  children,
  ...rest
}: ButtonProps) {
  const { system } = useTheme();
  const terminal = system === "terminal";
  return (
    <button
      // The variant, readable from outside: a test can count the primaries on a screen — the
      // one-primary-per-screen rule — without parsing class strings.
      data-variant={variant}
      className={cn(
        "inline-flex min-w-[var(--tap-min,24px)] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] transition disabled:cursor-not-allowed",
        SIZE[size],
        terminal && "font-mono",
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {terminal ? <>[&nbsp;{children}&nbsp;]</> : children}
    </button>
  );
}
