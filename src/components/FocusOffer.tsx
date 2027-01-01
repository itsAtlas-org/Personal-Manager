// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What stands under an answer about PM itself (#1478): for somebody who makes PM, their idea written out as a
// prompt to copy; for anybody else who wants something PM doesn't have, the way to make it. The prompt is a
// model's words in part, so it is drawn as plain text, and the two addresses are PM's own. A long one is folded
// to its first lines: the answer around it scrolls already, and a second scroll bar stood behind that one's.

import { useState } from "react";
import type { PmOffer } from "../lib/types";
import { Button, cn, CopyLinkButton } from "./ui";
import { say } from "../kit/lib/words";

const REPO = "https://github.com/itsAtlas-org/Personal-Manager/blob/main";

export function FocusOffer({ offer, compact }: { offer: PmOffer; compact: boolean }) {
  const { prompt, wish, a_mod, looked_online } = offer;
  return (
    <>
      {prompt && (
        <section
          aria-label={say("Your idea as a prompt")}
          className="mt-2 shrink-0 rounded-[var(--radius-sm)] border border-border bg-surface"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1">
            <span className="font-medium text-ink">{say("Your idea as a prompt")}</span>
            <CopyLinkButton url={prompt} what={say("prompt")} />
          </div>
          <Prompt text={prompt} compact={compact} />
          <p className="border-t border-border px-3 py-1.5 text-xs text-ink3">
            {say(
              "Written for Claude, because what PM knows about you says that you make PM. Nothing is sent until you paste it somewhere.",
            )}
          </p>
        </section>
      )}
      {wish && (!prompt || a_mod) && (
        <p className="mt-1.5 shrink-0 text-ink3">
          {a_mod && (
            <>
              {say("This could be a mod, an add-on that anyone can make:")}{" "}
              <a className="underline" href={`${REPO}/mods/README.md`}>
                {say("how to make a mod")}
              </a>
              .{" "}
            </>
          )}
          {!prompt && (
            <>
              {a_mod
                ? `${say("Or suggest it for PM itself:")} `
                : `${say("You can suggest it, or help build it:")} `}
              <a className="underline" href={`${REPO}/CONTRIBUTING.md`}>
                {say("how to contribute")}
              </a>
              .
            </>
          )}
        </p>
      )}
      {looked_online && (
        <p className="mt-1 shrink-0 text-xs text-ink4">
          {say("PM checked its public list on GitHub. Nothing you typed went there.")}
        </p>
      )}
    </>
  );
}

/** A prompt of this many lines or characters is folded. */
const LINES = { compact: 5, full: 12 };
const PER_LINE = 80;

function Prompt({ text, compact }: { text: string; compact: boolean }) {
  const [whole, setWhole] = useState(false);
  const most = compact ? LINES.compact : LINES.full;
  const lines = text.split("\n").reduce((n, l) => n + Math.ceil(l.length / PER_LINE || 1), 0);
  // A line or two more than that is not worth a button.
  const long = lines > most + 2;
  return (
    <>
      <div
        role="group"
        aria-label={say("The prompt")}
        className={cn(
          "select-text whitespace-pre-wrap px-3 py-2 text-ink2 [overflow-wrap:anywhere]",
          long && !whole && "pm-prompt-cut",
        )}
        style={long && !whole ? { maxHeight: `${most * 1.5}em` } : undefined}
      >
        {text}
      </div>
      {long && (
        <Button
          variant="tertiary"
          size="sm"
          className="mb-1 ml-1"
          aria-expanded={whole}
          onClick={() => setWhole(!whole)}
        >
          {whole ? say("Show less") : say("Show the whole prompt")}
        </Button>
      )}
    </>
  );
}
