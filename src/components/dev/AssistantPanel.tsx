// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Developer mode: what the assistant would read (#1441). The exact text a model would get, how much of
// the space each section takes and what was left out, for a model size and a "last look" the person
// picks. It is read when asked for, never by itself, and nothing is sent.

import { useState } from "react";
import { assistantBundle } from "../../lib/ipc";
import type { AssistantMode, AssistantPart } from "../../lib/types";
import { Button, Select } from "../ui";
import { DevPanel } from "./DevPanel";

/** The models a person can have, by how much they can read at once. */
const WINDOWS: { label: string; tokens: number | null }[] = [
  { label: "Cloud model", tokens: null },
  { label: "Local model, 32,768 tokens", tokens: 32_768 },
  { label: "Local model, 8,192 tokens", tokens: 8_192 },
  { label: "Local model, 4,096 tokens", tokens: 4_096 },
];

/** How long ago the last look is taken to be. PM keeps no last look until the briefing uses this. */
const SINCE: { label: string; hours: number | null }[] = [
  { label: "Yesterday", hours: 24 },
  { label: "3 days ago", hours: 72 },
  { label: "A week ago", hours: 168 },
  { label: "Never", hours: null },
];

const HOUR_MS = 3_600_000;

/** The fences are control characters, which a page shows as nothing. */
const shown = (text: string) => text.split("\u001f").join("␟");

export function AssistantPanel() {
  const [mode, setMode] = useState<AssistantMode>("what_changed");
  const [model, setModel] = useState(0);
  const [since, setSince] = useState(0);
  const [parts, setParts] = useState<AssistantPart[] | null>(null);
  const [at, setAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function look() {
    setBusy(true);
    setError(null);
    const { hours } = SINCE[since];
    const from = hours === null ? null : new Date(Date.now() - hours * HOUR_MS).toISOString();
    try {
      setParts(await assistantBundle(mode, WINDOWS[model].tokens, from));
      setAt(0);
    } catch (e) {
      setParts(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const part = parts?.[at];
  return (
    <DevPanel
      title="What the assistant reads"
      helpId="dev-assistant"
      subtitle="The exact text an AI model would get. Nothing is sent."
    >
      <form
        className="flex flex-wrap items-end gap-3 text-xs text-ink3"
        onSubmit={(e) => {
          e.preventDefault();
          void look();
        }}
      >
        <label className="flex flex-col gap-1">
          Read
          <Select value={mode} onChange={(e) => setMode(e.target.value as AssistantMode)}>
            <option value="what_changed">What changed</option>
            <option value="everything">Everything, by project</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          Last look
          <Select value={since} onChange={(e) => setSince(Number(e.target.value))}>
            {SINCE.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          For
          <Select value={model} onChange={(e) => setModel(Number(e.target.value))}>
            {WINDOWS.map((w, i) => (
              <option key={w.label} value={i}>
                {w.label}
              </option>
            ))}
          </Select>
        </label>
        <Button type="submit" disabled={busy}>
          {busy ? "Reading…" : "Show it"}
        </Button>
      </form>
      {error && (
        <p role="alert" className="mt-3 text-xs text-[var(--st-due)]">
          {error}
        </p>
      )}
      {parts && parts.length > 1 && (
        <label className="mt-4 flex items-center gap-2 text-xs text-ink3">
          Text
          <Select value={at} onChange={(e) => setAt(Number(e.target.value))}>
            {parts.map((p, i) => (
              <option key={p.project ?? ""} value={i}>
                {p.project ?? "Not in a project"}
              </option>
            ))}
          </Select>
          of {parts.length}
        </label>
      )}
      {part && <PartBody part={part} />}
    </DevPanel>
  );
}

function PartBody({ part }: { part: AssistantPart }) {
  return (
    <div className="mt-4 flex flex-col gap-3 text-xs">
      <p className="text-ink2">
        About <span className="font-num">{part.tokens.toLocaleString()}</span> of{" "}
        <span className="font-num">{part.room.toLocaleString()}</span> tokens used.
      </p>
      <table className="w-full border-collapse" aria-label="Sections">
        <thead>
          <tr className="border-b border-rule text-left text-ink3">
            <th className="py-1 font-normal">Section</th>
            <th className="py-1 text-right font-normal">Lines</th>
            <th className="py-1 text-right font-normal">Left out</th>
            <th className="py-1 text-right font-normal">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {part.sections.map((s) => (
            <tr key={s.kind} className="border-b border-rule last:border-0">
              <td className="py-1 text-ink2">
                {s.title}
                {s.note && <span className="text-ink3"> ({s.note})</span>}
              </td>
              <td className="py-1 text-right font-num text-ink">{s.lines.length}</td>
              <td className="py-1 text-right font-num text-ink">{s.left_out || ""}</td>
              <td className="py-1 text-right font-num text-ink">{s.tokens.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <pre
        aria-label="The exact text"
        tabIndex={0}
        className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-sm)] border border-rule bg-surface p-3 font-mono text-[0.6875rem] text-ink2"
      >
        {shown(part.text)}
      </pre>
    </div>
  );
}
