// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the assistant reads (#1441): each part of PM it looks at, how much there is, and the lines
// themselves beside the list; last in the list is the exact text a model would get. PM reads it on this
// computer when the tab opens and when a choice here changes. Nothing is sent.

import { useEffect, useState, type ReactNode } from "react";
import { assistantBundle } from "../../lib/ipc";
import type { AssistantMode, AssistantPart, AssistantSection } from "../../lib/types";
import { Button, Callout, SectionLabel, SegmentedControl, Select, Skeleton, cn } from "../ui";
import { SOURCES, SourceIcon, TEXT_ICON } from "./sources";
import { formatNumber } from "../../lib/format";
import { say, sayWith } from "../../kit/lib/words";

/** The models a person can have, by how much they can read at once. */
const WINDOWS: { label: string; tokens: number | null }[] = [
  { label: say("Cloud model"), tokens: null },
  { label: say("Local model, 32,768 tokens"), tokens: 32_768 },
  { label: say("Local model, 8,192 tokens"), tokens: 8_192 },
  { label: say("Local model, 4,096 tokens"), tokens: 4_096 },
];

/** How long ago the last look is taken to be. The daily plan goes by its own last run; this is only a look. */
const SINCE: { label: string; hours: number | null }[] = [
  { label: say("yesterday"), hours: 24 },
  { label: say("3 days ago"), hours: 72 },
  { label: say("a week ago"), hours: 168 },
  { label: say("the start"), hours: null },
];

const MODES: { value: AssistantMode; label: string }[] = [
  { value: "what_changed", label: say("What changed") },
  { value: "everything", label: say("Everything") },
];

const HOUR_MS = 3_600_000;

/** The row that isn't a part of PM: the whole text. */
const TEXT = "text";

/** The fences are control characters, which a page shows as nothing. */
const fenced = (text: string) => text.split("\u001f").join("␟");

/** A line as PM's pages write one: a capital first, and 29-12-2026 where a model gets 2026-12-29. */
const onThePage = (line: string) =>
  line.charAt(0).toUpperCase() + line.slice(1).replace(/\b(\d{4})-(\d\d)-(\d\d)\b/g, "$3-$2-$1");

/** The parts worth a row: one PM has nothing for yet (mail) is only in the exact text. */
const parts = (part: AssistantPart) => part.sections.filter((s) => s.kind in SOURCES);

export function AssistantReads({ contacts }: { contacts: boolean }) {
  const [mode, setMode] = useState<AssistantMode>("what_changed");
  const [model, setModel] = useState(0);
  const [since, setSince] = useState(0);
  const [again, setAgain] = useState(0);
  const [read, setRead] = useState<AssistantPart[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [project, setProject] = useState(0);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let here = true;
    setBusy(true);
    const { hours } = SINCE[since];
    const from = hours === null ? null : new Date(Date.now() - hours * HOUR_MS).toISOString();
    assistantBundle(mode, WINDOWS[model].tokens, from)
      .then((now) => {
        if (!here) return;
        setRead(now);
        setError(null);
      })
      .catch((e) => {
        if (!here) return;
        setRead(null);
        setError(String(e));
      })
      .finally(() => here && setBusy(false));
    return () => {
      here = false;
    };
    // `contacts` isn't sent: PM reads its own switch. It is here so that a change of it reads again.
  }, [mode, model, since, contacts, again]);

  const part = read?.[project] ?? read?.[0];
  return (
    <section
      id="sec-assistant-reads"
      className="@container"
      data-settings-section
      aria-labelledby="assistant-reads"
      aria-busy={busy}
      data-help="assistant-reads"
    >
      <SectionLabel id="assistant-reads">{say("What the assistant reads")}</SectionLabel>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl
          ariaLabel={say("How much it reads")}
          options={MODES}
          value={mode}
          onChange={(next) => {
            setMode(next);
            setProject(0);
          }}
        />
        <label className="flex items-center gap-2 text-xs text-ink3">
          {say("New since")}
          <Select value={since} onChange={(e) => setSince(Number(e.target.value))}>
            {SINCE.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </Select>
        </label>
        <Button variant="tertiary" disabled={busy} onClick={() => setAgain((n) => n + 1)}>
          {busy ? say("Reading…") : say("Read again")}
        </Button>
      </div>
      {error && (
        <Callout size="md" className="mt-3">
          {error}
        </Callout>
      )}
      {read && read.length > 1 && (
        <label className="mt-3 flex items-center gap-2 text-xs text-ink3">
          {say("Project")}
          <Select value={project} onChange={(e) => setProject(Number(e.target.value))}>
            {read.map((p, i) => (
              <option key={p.project ?? ""} value={i}>
                {p.project ?? say("Not in a project")}
              </option>
            ))}
          </Select>
        </label>
      )}
      {!read && !error && <Skeleton className="mt-3 h-80 w-full" />}
      {part && (
        <Reading part={part} open={open} onOpen={setOpen}>
          <label className="flex items-center gap-2">
            {say("For a")}
            <Select value={model} onChange={(e) => setModel(Number(e.target.value))}>
              {WINDOWS.map((w, i) => (
                <option key={w.label} value={i}>
                  {w.label}
                </option>
              ))}
            </Select>
          </label>
        </Reading>
      )}
    </section>
  );
}

/** The parts on the left, the chosen one's lines on the right (below, in a narrow window). `children` is
 *  the choice of model, which only the exact text shows. */
function Reading({
  part,
  open,
  onOpen,
  children,
}: {
  part: AssistantPart;
  open: string | null;
  onOpen: (kind: string) => void;
  children: ReactNode;
}) {
  const rows = parts(part);
  // Until one is picked, and when the picked one isn't in this project, the first with something in it.
  const shown =
    open === TEXT ? null : (rows.find((s) => s.kind === open) ?? rows.find((s) => s.lines.length));
  return (
    <div className="mt-3 grid rounded-[var(--radius-sm)] border border-rule @[40rem]:grid-cols-[15rem_minmax(0,1fr)]">
      <ul className="grid content-start gap-x-2 gap-y-0.5 border-b border-rule p-2 @[26rem]:grid-cols-2 @[40rem]:grid-cols-1 @[40rem]:border-b-0 @[40rem]:border-r">
        {rows.map((s) => (
          <Row
            key={s.kind}
            icon={SOURCES[s.kind].d}
            label={SOURCES[s.kind].label}
            count={s.lines.length}
            active={s === shown}
            onOpen={() => onOpen(s.kind)}
          />
        ))}
        <Row
          icon={TEXT_ICON}
          label={say("The exact text")}
          active={!shown}
          onOpen={() => onOpen(TEXT)}
        />
      </ul>
      <div className="min-w-0 p-4">
        {shown ? <Lines section={shown} /> : <ExactText part={part}>{children}</ExactText>}
      </div>
    </div>
  );
}

function Row({
  icon,
  label,
  count,
  active,
  onOpen,
}: {
  icon: string;
  label: string;
  count?: number;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={active || undefined}
        onClick={onOpen}
        className={cn(
          "flex min-h-[var(--tap-min,24px)] w-full items-center gap-2.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-sm transition-colors",
          active ? "bg-accent-soft font-medium text-ink" : "text-ink2 hover:text-ink",
        )}
      >
        <SourceIcon d={icon} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && <span className="font-num text-xs text-ink3">{count}</span>}
      </button>
    </li>
  );
}

/** Why a part isn't all there. The model is told the same thing about "the user". */
const noted = (s: AssistantSection) =>
  s.kind === "people"
    ? say("You haven't let the assistant read your contacts.")
    : say("Note: {note}.", { note: s.note });

function Lines({ section: s }: { section: AssistantSection }) {
  const { label } = SOURCES[s.kind];
  return (
    <>
      <h3 className="font-head text-sm font-semibold text-ink">{label}</h3>
      {s.note && <p className="mt-1 text-xs text-ink3">{noted(s)}</p>}
      {s.lines.length === 0 && !s.note && (
        <p className="mt-2 text-sm text-ink3">{say("Nothing here.")}</p>
      )}
      {/* Focusable, so the keyboard can scroll it. */}
      <ul
        tabIndex={0}
        aria-label={label}
        className="mt-2 max-h-[28rem] divide-y divide-rule overflow-y-auto text-sm text-ink2"
      >
        {s.lines.map((line, i) => (
          <li key={i} className="break-words py-1.5">
            {onThePage(line)}
          </li>
        ))}
      </ul>
      {s.left_out > 0 && (
        <p className="mt-2 text-xs text-ink3">
          {say("{leftOut} more left out: the ones that matter least now.", {
            leftOut: formatNumber(s.left_out),
          })}
        </p>
      )}
    </>
  );
}

function ExactText({ part, children }: { part: AssistantPart; children: ReactNode }) {
  return (
    <>
      <h3 className="font-head text-sm font-semibold text-ink">{say("The exact text")}</h3>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-ink3">
        {children}
        <p>
          {sayWith("About <span>{tokens}</span> of <span2>{room}</span2> tokens used", {
            span: (c) => <span className="font-num">{c}</span>,
            tokens: formatNumber(part.tokens),
            span2: (c) => <span className="font-num">{c}</span>,
            room: formatNumber(part.room),
          })}
        </p>
      </div>
      <pre
        aria-label="The exact text"
        tabIndex={0}
        className="mt-3 max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-sm)] border border-rule p-3 font-mono text-[0.6875rem] text-ink2"
      >
        {fenced(part.text)}
      </pre>
    </>
  );
}
