// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A provider's own sign-in, which its accounts all use: one quiet line once it is set up, and before that
// a card with the steps, the fields and the button. Google's and Microsoft's blocks fill it in.

import { useState, type ReactNode } from "react";
import { Button, Callout, Explain } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

export function SignInSetup({
  company,
  about,
  effort,
  steps,
  configured,
  clearLabel,
  busy,
  error,
  onClear,
  children,
}: {
  company: string;
  /** What it is, behind the ?. */
  about: ReactNode;
  /** What setting it up takes, in a line. */
  effort: string;
  steps: ReactNode;
  configured: boolean;
  clearLabel: string;
  busy: boolean;
  error: string | null;
  onClear: () => void;
  /** The fields and their button. */
  children: ReactNode;
}) {
  const [showSteps, setShowSteps] = useState(false);
  const heading = (
    <span className="flex items-center gap-1">
      <h4 className="text-sm font-semibold text-ink">
        {say("{company} sign-in (one-time setup)", { company })}
      </h4>
      <Explain title={say("What is the {company} sign-in?", { company })}>{about}</Explain>
    </span>
  );
  const problem = error && (
    <Callout as="p" className="mt-2">
      {error}
    </Callout>
  );
  if (configured) {
    return (
      <>
        <div className="conn-row">
          {heading}
          <span className="flex items-center gap-3">
            <span className="text-xs text-st-quick">
              {sayWith("<span>✓</span> Set up", { span: (c) => <span aria-hidden>{c}</span> })}
            </span>
            <Button variant="tertiary" size="sm" onClick={onClear} disabled={busy}>
              {clearLabel}
            </Button>
          </span>
        </div>
        {problem}
      </>
    );
  }
  return (
    <div className="conn-card">
      {heading}
      <p className="mt-0.5 text-xs text-ink3">{effort}</p>
      <Button
        size="sm"
        className="mt-2"
        aria-expanded={showSteps}
        onClick={() => setShowSteps((s) => !s)}
      >
        {showSteps ? say("Hide the steps") : say("How do I create this?")}
      </Button>
      {showSteps && <div className="mt-3">{steps}</div>}
      <div className="conn-fields">{children}</div>
      {problem}
    </div>
  );
}

/** The steps, numbered, each with a short name and what to do. */
export const SetupSteps = ({ children }: { children: ReactNode }) => (
  <ol className="conn-steps">{children}</ol>
);

export const SetupStep = ({ name, children }: { name: string; children: ReactNode }) => (
  <li>
    <span className="block text-sm font-medium text-ink">{name}</span>
    <span className="block text-xs text-ink3">{children}</span>
  </li>
);

/** A link to a page of the provider's, in the browser. */
export const PageLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <a
    href={href}
    target="_blank"
    rel="noreferrer"
    className="text-accent-text underline hover:brightness-110"
  >
    {children}
  </a>
);
