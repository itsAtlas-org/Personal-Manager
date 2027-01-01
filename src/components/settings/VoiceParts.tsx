// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the lists of Settings → Voice share: a speech model or a voice, whoever runs it, and how the ones on
// this computer come and go.

import type { ReactNode } from "react";

import { say, sayWith } from "../../kit/lib/words";
import { formatBytes } from "../../lib/format";
import type { VoiceJob, VoiceWeights } from "../../lib/types";
import { useDepth } from "../../theme";
import { IngestProgress } from "../IngestProgress";
import { Button, Explain } from "../ui";

/** One of several, as a radio button. */
export interface Choice {
  /** The name of the list's radio group. */
  group: string;
  chosen: boolean;
  onChoose: () => void;
  disabled?: boolean;
}

/** A speech model or a voice: its name, what is worth knowing about it, and what can be done with it. Without
 *  `choice` there is nothing to choose, only to have. */
export function ModelChoice({
  id,
  name,
  mark,
  explain,
  facts,
  about,
  choice,
  buttons,
  children,
}: {
  id: string;
  name: string;
  /** Beside the name, such as "PM's choice". */
  mark?: ReactNode;
  explain?: ReactNode;
  /** One line: where it is, what it costs. */
  facts: ReactNode;
  about?: ReactNode;
  choice?: Choice;
  buttons?: ReactNode;
  children?: ReactNode;
}) {
  const input = `${choice?.group ?? "voice"}-${id}`;
  return (
    <div className="rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-surface">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-2">
          {choice && (
            <input
              id={input}
              type="radio"
              name={choice.group}
              value={id}
              checked={choice.chosen}
              disabled={choice.disabled}
              onChange={choice.onChoose}
              aria-describedby={`${input}-about`}
              className="mt-1 shrink-0"
            />
          )}
          <div className="min-w-0 text-sm leading-snug">
            <div className="flex flex-wrap items-center gap-x-2">
              {choice ? (
                <label htmlFor={input} className="cursor-pointer text-ink2">
                  {name}
                </label>
              ) : (
                <span className="text-ink2">{name}</span>
              )}
              {mark && <span className="text-xs text-accent-text">{mark}</span>}
              {explain}
            </div>
            <div id={`${input}-about`} className="text-xs text-ink4">
              <p>{facts}</p>
              {about && <p className="max-w-prose">{about}</p>}
            </div>
          </div>
        </div>
        {buttons && <div className="flex flex-wrap justify-end gap-2">{buttons}</div>}
      </div>
      {children}
    </div>
  );
}

export function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="underline decoration-dotted underline-offset-2"
    >
      {children}
    </a>
  );
}

/** One that runs on this computer: how much of it is here, and the ways to fetch and remove it. */
export function WeightsRow({
  weights: m,
  ready,
  job,
  choice,
  mark,
  what,
  about,
  onDownload,
  onStop,
  onRemove,
  children,
}: {
  weights: VoiceWeights;
  /** It and the engine are here. */
  ready: boolean;
  /** What the engine is busy with, whoever it is for. */
  job: VoiceJob | null;
  choice?: Omit<Choice, "disabled">;
  /** Beside the name. */
  mark?: string;
  /** What it is, behind the question mark. */
  what: string;
  about: string;
  onDownload: () => void;
  onStop: () => void;
  onRemove: () => void;
  children?: ReactNode;
}) {
  const { showMeta } = useDepth();
  const busy = job !== null;
  const own = job?.model === m.id && job.kind !== "try" ? job : null;
  const begun = m.here > 0 && !m.whole;
  const number = { span: (c: ReactNode) => <span className="font-num">{c}</span> };
  return (
    <ModelChoice
      id={m.id}
      name={m.name}
      mark={mark}
      // One that isn't here yet can't be used: Download is what it needs first.
      choice={choice && { ...choice, disabled: !choice.chosen && (!ready || busy) }}
      explain={
        <Explain title={say("What is {name}?", { name: m.name })}>
          <p>{what}</p>
          <p>
            <Link href={m.licence.url}>{m.licence.name}</Link>: {m.licence.summary}
          </p>
          <p>
            <Link href={m.page}>{say("{maker}’s own page about it", { maker: m.maker })}</Link>
          </p>
        </Explain>
      }
      facts={
        <>
          {ready
            ? sayWith("On this computer, <span>{bytes}</span>", {
                ...number,
                bytes: formatBytes(m.bytes),
              })
            : begun
              ? sayWith("<span>{here} of {bytes}</span> has come", {
                  ...number,
                  here: formatBytes(m.here),
                  bytes: formatBytes(m.bytes),
                })
              : sayWith("By {maker}, <span>{bytes}</span> to download", {
                  ...number,
                  maker: m.maker,
                  bytes: formatBytes(m.bytes),
                })}
          {showMeta && (
            <>
              {" · "}
              <Link href={m.licence.url}>{m.licence.name}</Link>
              {!m.licence.open ? ` ${say("· its own terms")}` : ""}
            </>
          )}
        </>
      }
      about={about}
      buttons={
        own?.kind === "install" ? (
          <Button variant="secondary" size="sm" disabled={own.stopping} onClick={onStop}>
            {own.stopping ? say("Stopping…") : say("Stop")}
          </Button>
        ) : (
          <>
            {!ready && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                aria-label={
                  begun
                    ? say("Go on downloading {name}", { name: m.name })
                    : say("Download {name}", { name: m.name })
                }
                onClick={onDownload}
              >
                {begun ? say("Go on") : say("Download")}
              </Button>
            )}
            {m.here > 0 && (
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy}
                aria-label={say("Remove {name}", { name: m.name })}
                onClick={onRemove}
              >
                {own?.kind === "remove" ? say("Removing…") : say("Remove")}
              </Button>
            )}
          </>
        )
      }
    >
      {own?.kind === "install" && <JobProgress job={own} />}
      {children}
    </ModelChoice>
  );
}

const PHASES: Record<VoiceJob["phase"], string> = {
  engine: say("Setting up the speech engine"),
  model: say("Downloading the model"),
  loading: say("Loading the model"),
  listening: say("Listening to the recording"),
};

export function JobProgress({ job }: { job: VoiceJob }) {
  return (
    <IngestProgress
      // A phase that can't say how far it is shimmers, as each new one begins.
      key={job.phase}
      mode="percent"
      processed={job.of > 0 ? Math.floor((100 * job.here) / job.of) : 0}
      total={job.of > 0 ? 100 : null}
      label={PHASES[job.phase]}
      showLabel
      className="mt-2"
    />
  );
}
