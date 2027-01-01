// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What belongs to "This computer" in Settings → Voice: the speech models, their download, and whether the
// computer keeps up with the chosen one.

import { formatBytes, formatDateOnly } from "../../lib/format";
import type { VoiceModel, VoiceStatus, VoiceTrial } from "../../lib/types";
import { useDepth } from "../../theme";
import { say } from "../../kit/lib/words";
import { Button, Explain } from "../ui";
import { JobProgress, WeightsRow } from "./VoiceParts";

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
          <WeightsRow
            key={m.id}
            weights={m}
            // The engine can be missing with the model here: Download then fetches only that.
            ready={m.whole && (m.id !== chosen.id || status.ready)}
            job={job}
            choice={{
              group: "voice-model",
              chosen: m.id === chosen.id,
              onChoose: () => onChoose(m.id),
            }}
            what={say(
              "A speech model by {maker}. {about} It uses about {formatBytes} of memory while it listens, and gives it back a few minutes after you stop.",
              {
                maker: m.maker,
                about: m.about,
                formatBytes: formatBytes(m.memoryMb * 1024 * 1024),
              },
            )}
            about={m.about}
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
