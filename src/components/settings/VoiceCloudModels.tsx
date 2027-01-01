// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// OpenRouter's speech models in Settings → Voice, for whoever wants another than the one PM took: who makes
// each, what an hour of speech costs, and what it is good at.

import { useCallback, useEffect, useState } from "react";

import { formatDateOnly } from "../../lib/format";
import { voiceCloudModels } from "../../lib/ipc";
import type { VoiceCloudModel } from "../../lib/types";
import { fmtUsd } from "../../lib/usageFormat";
import { say, sayCount } from "../../kit/lib/words";
import { Button, Callout, Explain } from "../ui";
import { ModelChoice } from "./VoiceParts";

/** So many are shown until all are asked for. */
const FIRST = 4;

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
  const [models, setModels] = useState<VoiceCloudModel[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => {
    setFailed(null);
    voiceCloudModels()
      .then(setModels)
      .catch((e) => setFailed(String(e)));
  }, []);
  useEffect(load, [load]);

  const list = models ?? [];
  const own = list.find((m) => m.id === chosen);
  // One more is no reason for a button.
  const short = !all && list.length > FIRST + 1;
  const shown = short ? list.slice(0, FIRST) : list;
  // The one in use is always there, also when it is further down the list.
  const rows = own && !shown.includes(own) ? [own, ...shown] : shown;
  return (
    <>
      <div role="radiogroup" aria-label={say("OpenRouter’s speech models")}>
        <div className="flex items-center gap-1 px-2 text-xs font-medium text-ink3">
          {say("Speech model")}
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
        </div>
        {!models && !failed && (
          <p role="status" className="px-2 py-1.5 text-xs text-ink3">
            {say("Loading…")}
          </p>
        )}
        {/* It stays in use when the list didn't come, and when OpenRouter no longer has it. */}
        {chosen && !own && (models || failed) && (
          <ModelChoice
            group="voice-cloud-model"
            id={chosen}
            name={chosen}
            facts={models ? say("OpenRouter no longer offers it.") : say("In use")}
            chosen
            onChoose={() => {}}
          />
        )}
        {rows.map((m) => (
          <ModelChoice
            key={m.id}
            group="voice-cloud-model"
            id={m.id}
            name={m.name}
            mark={m === list[0] && !m.ends ? say("PM’s choice") : undefined}
            facts={facts(m)}
            about={NOTES.find(([part]) => m.id.includes(part))?.[1]}
            chosen={m.id === chosen}
            onChoose={() => onChoose(m.id)}
          />
        ))}
      </div>
      {short && (
        <Button variant="tertiary" size="sm" onClick={() => setAll(true)}>
          {sayCount(list.length, "Show the {n} model", "Show all {n} models")}
        </Button>
      )}
      {failed && (
        <Callout tone="warning" size="sm" role="alert">
          {failed}{" "}
          <Button variant="tertiary" size="xs" onClick={load}>
            {say("Try again")}
          </Button>
        </Callout>
      )}
      {models?.length === 0 && (
        <p className="px-2 text-xs text-ink3">
          {say("OpenRouter offers no speech model with zero data retention right now.")}
        </p>
      )}
    </>
  );
}

/** Who made it, what it costs, and when it ends, as far as each is known. */
function facts(m: VoiceCloudModel): string {
  return [
    m.maker && say("By {maker}", { maker: m.maker }),
    m.usdPerHour !== null && say("{price} for an hour of speech", { price: fmtUsd(m.usdPerHour) }),
    m.ends && say("until {day}", { day: formatDateOnly(m.ends) }),
  ]
    .filter(Boolean)
    .join(" · ");
}
