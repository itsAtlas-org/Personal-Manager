// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// OpenRouter's speech models in Settings → Voice, for whoever wants another than the one PM took: who makes
// each, what an hour of speech costs, and what it is good at.

import { voiceCloudModels } from "../../lib/ipc";
import { fmtUsd } from "../../lib/usageFormat";
import { say } from "../../kit/lib/words";
import { Explain } from "../ui";
import { OnlineModels, useOnlineList } from "./OnlineModels";

/** What PM knows about a model that OpenRouter's list doesn't say, by a part of its id. The first that fits
 *  counts. From public tests and the makers' own pages, read on 2026-12-31: Artificial Analysis for
 *  English, Open ASR for German and Hindi. */
const NOTES: [string, string][] = [
  [
    "/mai-transcribe-2.5",
    say(
      "Among the most accurate in English. Knows about 60 languages, German, Hindi and Chinese too.",
    ),
  ],
  [
    "/scribe-v3",
    say("Among the most accurate in English. Worth a try when names or Hindi come out wrong."),
  ],
  [
    "/voxtral-small-transcribe-3",
    say("Among the most accurate in English, from a European company. Knows about 50 languages."),
  ],
  [
    "/voxtral-mini-transcribe-3",
    say("Nearly as accurate as its larger sister, for a little less."),
  ],
  [
    "/qwen3-asr-1.7b",
    say("Good value in German, Hindi and Chinese. The words can take a few seconds to come."),
  ],
  ["/nova-3", say("Very fast. Less accurate in Hindi.")],
  ["/transcribe-2", say("Accurate in English, German and Chinese. Doesn’t know Hindi.")],
  ["/nemotron-3.5-transcribe", say("Good in German and Hindi. Writes numbers as words.")],
  ["/whisper-large-v3", say("An older model. Weak in Hindi.")],
  ["/parakeet", say("Knows European languages only.")],
];

export function VoiceCloudModels({
  chosen,
  onChoose,
}: {
  chosen: string | null;
  onChoose: (id: string) => void;
}) {
  const from = useOnlineList(voiceCloudModels);
  return (
    <OnlineModels
      group="voice-cloud-model"
      label={say("OpenRouter’s speech models")}
      heading={say("Speech model")}
      explain={
        <Explain title={say("Which models are listed?")}>
          <p>
            {say(
              "Those that OpenRouter offers for speech with zero data retention: the company that runs the model keeps nothing of what you say. The ones PM knows to be good in several languages come first.",
            )}
          </p>
          <p>
            {say(
              "The prices are OpenRouter’s and can change. What your own speech cost is in Usage.",
            )}
          </p>
        </Explain>
      }
      from={from}
      chosen={chosen}
      onChoose={(m) => onChoose(m.id)}
      price={(m) =>
        m.usdPerHour === null
          ? null
          : say("{price} for an hour of speech", { price: fmtUsd(m.usdPerHour) })
      }
      about={(m) => NOTES.find(([part]) => m.id.includes(part))?.[1]}
      none={say("OpenRouter offers no speech model with zero data retention right now.")}
    />
  );
}
