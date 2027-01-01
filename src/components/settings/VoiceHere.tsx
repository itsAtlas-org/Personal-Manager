// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What belongs to "This computer" in Settings → Voice: the speech models, their download, and whether the
// computer keeps up with the chosen one.

import { formatBytes, formatDateOnly } from "../../lib/format";
import type { VoiceJob, VoiceModel, VoiceStatus, VoiceTrial } from "../../lib/types";
import { useDepth } from "../../theme";
import { say, sayWith } from "../../kit/lib/words";
import { IngestProgress } from "../IngestProgress";
import { Button, Explain } from "../ui";
import { Link, ModelChoice } from "./VoiceParts";

const PHASES: Record<VoiceJob["phase"], string> = {
  engine: say("Setting up the speech engine"),
  model: say("Downloading the model"),
  loading: say("Loading the model"),
  listening: say("Listening to the recording"),
};

/** What a try came to, in a sentence. */
const VERDICTS: Record<VoiceTrial["verdict"], string> = {
  keeps_up: say("This computer keeps up. Words come as they are said."),
  barely: say(
    "This computer only just keeps up. Words may come late while other programs are busy.",
  ),
  too_slow: say("This computer is too slow for this model. Words would come later and later."),
  wrong_words: say("The words came out wrong, so this model doesn't work well on this computer."),
};

export interface HereProps {
  status: VoiceStatus;
  /** The one in use, or the first of the list. */
  chosen: VoiceModel;
  onChoose: (id: string) => void;
  onDownload: (id: string) => void;
  onStop: () => void;
  onRemove: (model: VoiceModel) => void;
  onTry: () => void;
}

export function VoiceHere({
  status,
  chosen,
  onChoose,
  onDownload,
  onStop,
  onRemove,
  onTry,
}: HereProps) {
  const { job, models } = status;
  return (
    <>
      <div
        role="radiogroup"
        aria-label={say("Speech model on this computer")}
        data-help="settings-voice-model"
      >
        <div className="flex items-center gap-1 px-2 text-xs font-medium text-ink3">
          {say("Speech model")}
          <Explain title={say("What does Download fetch?")}>
            <p>
              {say(
                "The speech engine from PyPI and the model from Hugging Face, once, when you press it. PM tells them nothing about you. The model then runs in a process of its own that PM keeps off the internet.",
              )}
            </p>
          </Explain>
        </div>
        {/* The model that tells voices apart is Meetings' matter. */}
        {job?.model === status.speakers.id && (
          <p role="status" className="px-2 text-xs text-ink3">
            {say(
              "PM is busy with the model that tells voices apart in Meetings. This waits for it.",
            )}
          </p>
        )}
        {models.map((m) => (
          <ModelRow
            key={m.id}
            model={m}
            // The engine can be missing with the model here: Download then fetches only that.
            ready={m.whole && (m.id !== chosen.id || status.ready)}
            chosen={m.id === chosen.id}
            job={job?.model === m.id && job.kind !== "try" ? job : null}
            busy={job !== null}
            onChoose={() => onChoose(m.id)}
            onDownload={() => onDownload(m.id)}
            onStop={onStop}
            onRemove={() => onRemove(m)}
          />
        ))}
      </div>
      <div className="mt-2 px-2" data-help="settings-voice-try">
        <Try status={status} onTry={onTry} onStop={onStop} />
      </div>
    </>
  );
}

function ModelRow({
  model: m,
  ready,
  chosen,
  job,
  busy,
  onChoose,
  onDownload,
  onStop,
  onRemove,
}: {
  model: VoiceModel;
  ready: boolean;
  chosen: boolean;
  job: VoiceJob | null;
  busy: boolean;
  onChoose: () => void;
  onDownload: () => void;
  onStop: () => void;
  onRemove: () => void;
}) {
  const { showMeta } = useDepth();
  const begun = m.here > 0 && !m.whole;
  const number = { span: (c: React.ReactNode) => <span className="font-num">{c}</span> };
  return (
    <ModelChoice
      group="voice-model"
      id={m.id}
      name={m.name}
      chosen={chosen}
      onChoose={onChoose}
      // One that isn't here yet can't be used: Download is what it needs first.
      disabled={!chosen && (!ready || busy)}
      explain={
        <Explain title={say("What is {name}?", { name: m.name })}>
          <p>
            {say(
              "A speech model by {maker}. {about} It uses about {formatBytes} of memory while it listens, and gives it back a few minutes after you stop.",
              {
                maker: m.maker,
                about: m.about,
                formatBytes: formatBytes(m.memoryMb * 1024 * 1024),
              },
            )}
          </p>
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
      about={m.about}
      buttons={
        job?.kind === "install" ? (
          <Button variant="secondary" size="sm" disabled={job.stopping} onClick={onStop}>
            {job.stopping ? say("Stopping…") : say("Stop")}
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
                {job?.kind === "remove" ? say("Removing…") : say("Remove")}
              </Button>
            )}
          </>
        )
      }
    >
      {job?.kind === "install" && <JobProgress job={job} />}
    </ModelChoice>
  );
}

function Try({
  status,
  onTry,
  onStop,
}: {
  status: VoiceStatus;
  onTry: () => void;
  onStop: () => void;
}) {
  const { showMeta } = useDepth();
  const { ready, trial } = status;
  const job = status.job?.kind === "try" ? status.job : null;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 text-sm leading-snug">
          <span className="flex items-center gap-1 text-ink2">
            {say("Does this computer keep up?")}
            <Explain title={say("What does it measure?")}>
              <p>
                {say(
                  "PM gives the model a short recording of its own at the speed somebody speaks, twice. It measures how soon the words come, how far behind they fall, and how many are wrong. Your microphone stays off, and you won’t hear anything.",
                )}
              </p>
            </Explain>
          </span>
          <p role="status" className="max-w-prose text-xs text-ink4">
            {job
              ? say("PM is letting the model listen to a recording.")
              : !ready
                ? say("Download the model first.")
                : trial
                  ? VERDICTS[trial.verdict]
                  : say("See whether this computer keeps up. It takes about half a minute.")}
          </p>
        </div>
        {job ? (
          <Button variant="secondary" size="sm" disabled={job.stopping} onClick={onStop}>
            {job.stopping ? say("Stopping…") : say("Stop")}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            disabled={!ready || status.job !== null}
            onClick={onTry}
          >
            {trial && ready ? say("Try again") : say("Try it")}
          </Button>
        )}
      </div>
      {job && (
        <>
          <JobProgress job={job} />
          <p className="mt-2 min-h-12 text-sm text-ink" data-testid="voice-heard">
            {job.heard}
          </p>
        </>
      )}
      {!job && ready && trial && showMeta && (
        <p className="mt-1 text-xs text-ink3" data-testid="voice-figures">
          {figures(trial)}
        </p>
      )}
    </>
  );
}

function JobProgress({ job }: { job: VoiceJob }) {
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

/** The measurements of a try, for whoever wants them. */
export function figures(t: VoiceTrial): string {
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return [
    formatDateOnly(t.day),
    t.firstWordMs !== null &&
      say("first word after {firstWordMs}", { firstWordMs: seconds(t.firstWordMs) }),
    say("at most {longestDelayMs} behind", { longestDelayMs: seconds(t.longestDelayMs) }),
    say("{x} processor cores", { x: (t.coresTenths / 10).toFixed(1) }),
    t.memoryBytes !== null &&
      say("{memoryBytes} of memory", { memoryBytes: formatBytes(t.memoryBytes) }),
    say("{wordsWrong} of {words} words wrong", { wordsWrong: t.wordsWrong, words: t.words }),
  ]
    .filter(Boolean)
    .join(" · ");
}
