// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Developer mode only (#1445): a way to see changes, the yes and the undo before the Focus box (#1446) and
// the daily report suggest any. Everything goes the usual way, with what is really in PM and no AI model.

import { useState } from "react";
import { assistantTry } from "../../lib/ipc";
import type { AssistantProposed } from "../../lib/types";
import { Button, Callout, Input, SectionLabel } from "../ui";
import { ChangePrompt } from "./ChangePrompt";
import { say } from "../../kit/lib/words";

export function AssistantTry() {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<AssistantProposed | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function suggest(task: string | null) {
    setBusy(true);
    setError(null);
    try {
      const proposed = await assistantTry(task);
      if (task !== null) {
        setAsked(proposed);
        setText("");
        if (proposed.entries.length === 0) setError(say("PM can't add that."));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="sec-assistant-try"
      data-settings-section
      aria-label={say("Try the changes")}
      data-help="assistant-try"
    >
      <SectionLabel>{say("Try the changes")}</SectionLabel>
      <p className="mt-1 text-xs text-ink3">
        {say(
          "Developer mode. No AI model is used, and these change your real tasks once you say yes.",
        )}
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void suggest(text);
        }}
      >
        <Input
          className="min-w-48 flex-1"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={say("A task to ask for")}
          placeholder={say("Call the bank")}
        />
        <Button type="submit" disabled={busy || !text.trim()}>
          {say("Ask for this task")}
        </Button>
        <Button type="button" variant="tertiary" disabled={busy} onClick={() => void suggest(null)}>
          {say("Suggest a few changes")}
        </Button>
      </form>
      {error && <Callout className="mt-2">{error}</Callout>}
      {asked && asked.entries.length > 0 && (
        <div className="mt-2">
          <ChangePrompt key={asked.entries[0].id} proposed={asked} onDone={() => setAsked(null)} />
        </div>
      )}
    </section>
  );
}
