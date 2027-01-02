// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a meeting's document says who spoke, on the Meetings page before a recording. PM knows the two sides
// of a call by itself. To tell the others apart, or people in one room, it needs a model, which is fetched
// here and nowhere else.

import { useEffect, useState } from "react";

import { formatBytes } from "../../lib/format";
import { installSpeakers, removeSpeakers, stopVoice, voiceStatus } from "../../lib/ipc";
import type { VoiceStatus } from "../../lib/types";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  Progress,
  SettingRow,
  Toggle,
  type FieldA11y,
} from "../ui";
import { say } from "../../kit/lib/words";

/** How often the page asks how far a download is. */
const ASK_AGAIN = 500;

interface Props {
  on: boolean;
  onChange: (on: boolean) => void;
  /** Whether what this computer plays is recorded too. */
  computer: boolean;
  /** Null until PM has said. */
  voice: VoiceStatus | null;
  onVoice: (now: VoiceStatus) => void;
}

export function SpeakerSwitch({ on, onChange, computer, voice, onVoice }: Props) {
  const apart = voice?.speakers.whole;
  const says = apart
    ? say(
        "The document has a label for each voice, such as Speaker 1. You can give them their names there.",
      )
    : computer
      ? say("You, and Others for everybody this computer plays.")
      : say("Your microphone hears everybody in the room, so PM needs the model below for that.");
  return (
    <>
      <SettingRow label={say("Say who spoke")} description={says}>
        {(a11y) => <Toggle {...a11y} checked={on} onChange={onChange} />}
      </SettingRow>
      {on && voice && <TheModel voice={voice} onVoice={onVoice} />}
    </>
  );
}

function TheModel({ voice, onVoice }: { voice: VoiceStatus; onVoice: Props["onVoice"] }) {
  const { speakers: model, by } = voice;
  const job = voice.job?.model === model.id ? voice.job : null;
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const run = (what: () => Promise<VoiceStatus>) => {
    setError(null);
    what()
      .then(onVoice)
      .catch((e) => setError(String(e)));
  };

  // Once more after every answer, while something runs.
  useEffect(() => {
    if (!voice.job) return;
    const later = setTimeout(() => {
      voiceStatus()
        .then(onVoice)
        .catch(() => onVoice({ ...voice }));
    }, ASK_AGAIN);
    return () => clearTimeout(later);
  }, [voice, onVoice]);

  const buttons = (a11y: FieldA11y["controlProps"]) => {
    const has = { "aria-describedby": a11y["aria-describedby"] };
    if (job?.kind === "install") {
      return (
        <Button
          {...has}
          type="button"
          variant="secondary"
          size="sm"
          disabled={job.stopping}
          onClick={() => run(stopVoice)}
        >
          {job.stopping ? say("Stopping…") : say("Stop")}
        </Button>
      );
    }
    return (
      <span className="flex gap-2">
        {model.here > 0 && (
          <Button
            {...has}
            type="button"
            variant="tertiary"
            size="sm"
            disabled={voice.job !== null}
            onClick={() => setRemoving(true)}
          >
            {job ? say("Removing…") : model.whole ? say("Remove the model") : say("Remove")}
          </Button>
        )}
        {!model.whole && (
          <Button
            {...has}
            type="button"
            variant="secondary"
            size="sm"
            disabled={voice.job !== null}
            onClick={() => run(installSpeakers)}
          >
            {model.here > 0
              ? say("Go on")
              : say("Download {bytes}", { bytes: formatBytes(model.bytes) })}
          </Button>
        )}
      </span>
    );
  };

  const trouble = error ?? (voice.troubleWith === model.id ? voice.trouble : null);
  return (
    <>
      <SettingRow
        label={say("Tell each voice apart")}
        description={
          model.whole
            ? say("Once the meeting is over, a model on this computer does it.")
            : say(
                "Speaker 1, Speaker 2 and so on, in a call and in one room. It takes a model on this computer.",
              )
        }
        explain={
          <Explain title={say("How does PM know who speaks?")}>
            <p>
              {say(
                "While PM records, it goes by where the sound comes from: what your microphone hears is you, and what this computer plays is the others.",
              )}
            </p>
            <p>
              {say(
                "Once the meeting is over, {name} by {maker} hears when another voice speaks, for up to 8 voices. It runs on this computer and doesn’t know whose voice it is: you say that. PM keeps nothing of these voices, and a new meeting begins at Speaker 1 again.",
                { name: model.name, maker: model.maker },
              )}
            </p>
            <p>
              {by === "openai" || by === "openrouter"
                ? by === "openai"
                  ? say(
                      "It makes mistakes, most of all when people speak at the same time. OpenAI also doesn’t tell PM when each word was said, so PM guesses that, and more words end up with the wrong person.",
                    )
                  : say(
                      "It makes mistakes, most of all when people speak at the same time. OpenRouter also doesn’t tell PM when each word was said, so PM guesses that, and more words end up with the wrong person.",
                    )
                : say("It makes mistakes, most of all when people speak at the same time.")}
            </p>
            <p>
              <Link href={model.licence.url}>{model.licence.name}</Link>: {model.licence.summary}{" "}
              <Link href={model.page}>
                {say("{maker}’s own page about it", { maker: model.maker })}
              </Link>
            </p>
          </Explain>
        }
      >
        {buttons}
      </SettingRow>
      {job?.kind === "install" && (
        <Progress
          label={say("Downloading the model")}
          value={job.of > 0 ? job.here / job.of : null}
          valueText={say("{here} of {of}", {
            here: formatBytes(job.here),
            of: formatBytes(job.of),
          })}
        />
      )}
      {voice.job && !job && (
        <p role="status" className="text-xs text-ink3">
          {say("PM is busy with a speech model, in Settings under Voice. This waits for it.")}
        </p>
      )}
      {trouble && (
        <Callout tone="danger" size="sm" role="alert">
          {trouble}
        </Callout>
      )}
      <ConfirmDialog
        open={removing}
        title={say("Remove {name}?", { name: model.name })}
        confirmLabel={say("Remove")}
        danger
        onConfirm={() => {
          setRemoving(false);
          run(removeSpeakers);
        }}
        onClose={() => setRemoving(false)}
      >
        {say("It frees {here}. You can download it again at any time.", {
          here: formatBytes(model.here),
        })}
      </ConfirmDialog>
    </>
  );
}

function Link({ href, children }: { href: string; children: React.ReactNode }) {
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
