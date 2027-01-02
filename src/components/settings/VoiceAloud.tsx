// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own voice, in Settings → Voice: who reads the assistant's answers aloud in a talk, in which voice, how
// fast, and how long a pause is the end of what the user says. What an answer holds can be anything PM knows,
// so a company is asked about by itself here, whoever writes down what the user says.

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { useTalkOn, useVoiceInputOn } from "../../lib/dictation/on";
import { formatBytes } from "../../lib/format";
import { setVoiceAloud, voiceOnlineVoices, voiceStatus } from "../../lib/ipc";
import { useSample, type Sample } from "../../lib/talk/sample";
import { chosenOf, ownLanguage, speaks } from "../../lib/talk/voices";
import type {
  VoiceAloud as Aloud,
  VoiceAloudChange,
  VoiceOnlineChoice,
  VoiceOnlineModel,
  VoicePack,
  VoiceStatus,
} from "../../lib/types";
import { fmtUsd } from "../../lib/usageFormat";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  RadioChoice,
  SectionInfo,
  SectionLabel,
  Select,
  SettingRow,
  Toggle,
} from "../ui";
import { ListFailed, OnlineModels, useOnlineList } from "./OnlineModels";
import { ElevenLabsPicker, VoicePicker } from "./VoicePicker";
import { WeightsRow } from "./VoiceParts";
import { say, sayWith } from "../../kit/lib/words";

type Company = "openrouter" | "elevenlabs";
type Who = "here" | Company;

const CHOICES: { value: Who; label: string; detail: string }[] = [
  { value: "here", label: say("This computer"), detail: say("What PM says to you stays here.") },
  {
    value: "openrouter",
    label: "OpenRouter",
    detail: say("PM’s answers leave this computer. Many voices, charged to your key."),
  },
  {
    value: "elevenlabs",
    label: "ElevenLabs",
    detail: say("PM’s answers leave this computer. Thousands of voices, which speak with feeling."),
  },
];

/** What saying yes to each means. */
const COMPANIES: Record<Company, { name: string; asks: string }> = {
  openrouter: {
    name: "OpenRouter",
    asks: say(
      "From now on, what the assistant says to you in a talk leaves this computer: it goes to OpenRouter and a company behind it, and is charged to your key. It can hold anything PM knows, such as your mail and your calendar, but your health figures only if you also let the assistant send them to OpenRouter. PM asks for zero data retention every time. You can change this at any time.",
    ),
  },
  elevenlabs: {
    name: "ElevenLabs",
    asks: say(
      "From now on, what the assistant says to you in a talk leaves this computer: it goes to ElevenLabs, and is charged to your key. It can hold anything PM knows, such as your mail and your calendar, but never your health figures. ElevenLabs may train its models on it, unless you turn that off under Data use in your account there. You can change this at any time.",
    ),
  },
};

/** About so many letters are read in an hour, in thousands. */
const THOUSANDS_AN_HOUR = 54;
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];

const priceOf = (m: VoiceOnlineModel) =>
  m.usdPerThousand === null
    ? null
    : say("about {price} for an hour of speech", {
        price: fmtUsd(m.usdPerThousand * THOUSANDS_AN_HOUR),
      });

const fromOpenRouter = () => voiceOnlineVoices("openrouter");
const fromElevenLabs = () => voiceOnlineVoices("elevenlabs");

export function VoiceAloud({
  status,
  run,
  trouble,
  hasKey,
  waiting,
  keyForm,
  onKeyWanted,
  onDownload,
  onStop,
  onRemove,
}: {
  status: VoiceStatus;
  /** Do it, show how it stands then, and say why when it can't be done. */
  run: (what: () => Promise<VoiceStatus>, then?: () => void) => void;
  /** Why something here couldn't be done. */
  trouble: string | null;
  /** Whether there is a key of ElevenLabs. */
  hasKey: boolean;
  /** Another question is open: the one here comes after it. */
  waiting: boolean;
  /** The form for it, or where it is when it is on the page already. */
  keyForm: ReactNode;
  /** ElevenLabs was pressed without one. */
  onKeyWanted: (wanted: boolean) => void;
  onDownload: (id: string) => void;
  onStop: () => void;
  onRemove: (voice: VoicePack) => void;
}) {
  const { aloud } = status;
  const by = aloud.by as Who;
  const canTalk = useTalkOn();
  const voiceOn = useVoiceInputOn();
  /** The company that was pressed, until the user has said yes to it. */
  const [asked, setAsked] = useState<Company | null>(null);
  /** ElevenLabs was pressed and has no key. */
  const [waits, setWaits] = useState(false);
  /** The user has said yes to ElevenLabs, and their account has no voice: it begins with the first they add. */
  const [bare, setBare] = useState(false);
  const begins = bare && by !== "elevenlabs";
  /** Still so when that voice has come? */
  const beginsNow = useRef(begins);
  useEffect(() => {
    beginsNow.current = begins;
  }, [begins]);
  const [choosing, setChoosing] = useState<Who | null>(null);
  const sample = useSample();
  const change = (what: VoiceAloudChange) => run(() => setVoiceAloud(what));

  const saved = waits && hasKey && !waiting && by !== "elevenlabs";
  const asking = asked ?? (saved ? "elevenlabs" : null);
  const answered = () => {
    setAsked(null);
    setWaits(false);
    onKeyWanted(false);
  };
  const press = (who: Who) => {
    const missing = who === "elevenlabs" && !hasKey;
    setWaits(missing);
    setBare(false);
    onKeyWanted(missing);
    if (who === by) return;
    if (who === "here") change({ by: "here" });
    else if (!missing) setAsked(who);
  };
  /** With the voice that was chosen there before, or the one PM would take. */
  const choose = (company: Company) => {
    setChoosing(company);
    run(
      async () => {
        const before = aloud[company];
        if (before) return setVoiceAloud({ by: company });
        const models = await voiceOnlineVoices(company);
        const first = models.map((m) => chosenOf(m)).find((c) => c !== null);
        if (!first && company === "elevenlabs") {
          setBare(true);
          return voiceStatus();
        }
        if (!first)
          throw say("{company} offers no voice right now.", { company: COMPANIES[company].name });
        return setVoiceAloud({ by: company, [company]: first });
      },
      () => setChoosing(null),
    );
  };

  /** What belongs to a choice, right beneath it. */
  const panels: Record<Who, ReactNode> = {
    here: (by === "here" || status.voices.some((v) => v.id === status.job?.model)) && (
      <Here
        status={status}
        onSound={(sound) => change({ sound })}
        onDownload={onDownload}
        onStop={onStop}
        onRemove={onRemove}
      />
    ),
    openrouter: by === "openrouter" && (
      <OpenRouterVoices
        chosen={aloud.openrouter}
        onChoose={(openrouter) => change({ openrouter })}
        sample={sample}
      />
    ),
    elevenlabs: (by === "elevenlabs" || waits || begins) && (
      <>
        {(by === "elevenlabs" || begins) && hasKey && (
          <ElevenLabsVoices
            chosen={aloud.elevenlabs}
            onChoose={(elevenlabs) =>
              change(beginsNow.current ? { by: "elevenlabs", elevenlabs } : { elevenlabs })
            }
            sample={sample}
          />
        )}
        {!hasKey && keyForm}
      </>
    ),
  };

  return (
    <div
      id="sec-voice-aloud"
      data-settings-section
      className="pm-set-section pm-set-rows"
      data-help="settings-voice-aloud"
    >
      <SectionLabel>{say("PM’s voice")}</SectionLabel>
      <p className="max-w-prose text-sm text-ink3">
        {canTalk
          ? say(
              "Press the live talk icon beside the box on Focus and speak with the assistant. It answers in this voice.",
            )
          : voiceOn
            ? say(
                "For talking with the assistant, which is off. Turn it on in Settings under Assistant, and Focus has an icon for a live talk.",
              )
            : say(
                "For talking with the assistant, which needs the Voice mod. You find it in the Mods tab.",
              )}
      </p>
      <div role="group" aria-label={say("Who reads the answers aloud")} className="mt-2">
        {CHOICES.map(({ value, label, detail }) => (
          <Fragment key={value}>
            <RadioChoice
              name="voice-aloud-by"
              value={value}
              // What was pressed, also while its question or its key is open.
              current={choosing ?? asking ?? (waits || begins ? "elevenlabs" : by)}
              onSelect={press}
              label={label}
              detail={detail}
              disabled={choosing !== null}
            />
            {panels[value] && <div className="mb-3 pl-6">{panels[value]}</div>}
          </Fragment>
        ))}
      </div>
      {trouble && (
        <Callout tone="danger" size="sm" role="alert">
          {trouble}
        </Callout>
      )}
      <Hear status={status} sample={sample} />
      <Speed aloud={aloud} onChange={(speed) => change({ speed })} />
      <SettingRow
        label={say("How long PM waits when you pause")}
        description={say("Choose Long if PM answers before you have finished.")}
      >
        {(a11y) => (
          <Select
            {...a11y}
            compact
            value={aloud.patience}
            onChange={(e) => change({ patience: e.target.value as Aloud["patience"] })}
          >
            <option value="quick">{say("Short")}</option>
            <option value="normal">{say("Normal")}</option>
            <option value="patient">{say("Long")}</option>
          </Select>
        )}
      </SettingRow>
      <SettingRow
        label={say("I wear headphones in a talk")}
        description={
          // So that the switch stays beside it.
          <span className="block max-w-prose">
            {say(
              "You can then interrupt PM by speaking. Without headphones its microphone is closed while it speaks, or it would hear itself, and you press Stop instead.",
            )}
          </span>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={aloud.headphones}
            onChange={(headphones) => change({ headphones })}
          />
        )}
      </SettingRow>
      <SectionInfo title={say("What happens in a talk?")} helpId="settings-voice-aloud">
        <p>
          {say(
            "PM listens until you pause, gives your words to the assistant as if you had typed them, and reads its answer aloud. Then it listens again, until you say “Goodbye” or press End talk. What you said and what it answered is in the box as always.",
          )}
        </p>
        <p>
          {say(
            "The assistant still changes nothing by itself: it reads the change aloud and asks, and you say or press yes.",
          )}
        </p>
        <p>
          {say(
            "Who writes down what you say is chosen above, and the assistant’s model under AI & Models. Only the reading aloud is chosen here.",
          )}
        </p>
        <p>
          {sayWith("<b>This computer:</b> the answers go nowhere. The voice you download speaks.", {
            b: (c) => <b>{c}</b>,
          })}
        </p>
        <p>
          {sayWith(
            "<b>OpenRouter:</b> each sentence goes out as text, and comes back as sound. PM asks for zero data retention every time, and lists only models that offer it.",
            { b: (c) => <b>{c}</b> },
          )}
        </p>
        <p>
          {sayWith(
            "<b>ElevenLabs:</b> each sentence goes out as text, with your own key. ElevenLabs keeps it as your account there says, and may train its models on it unless you turn that off.",
            { b: (c) => <b>{c}</b> },
          )}
        </p>
        <p>
          {say(
            "ElevenLabs’ v4 Turbo can say a sentence warmly, calmly or cheerfully. The assistant chooses that for what it says, and you neither see nor hear the words for it. Other voices aren’t told.",
          )}
        </p>
        <p>
          {say("What a company charges is in Usage, and your daily limit for it counts here too.")}
        </p>
      </SectionInfo>
      <ConfirmDialog
        open={asking !== null}
        title={say("Let {company} read the answers aloud?", {
          company: asking ? COMPANIES[asking].name : "",
        })}
        confirmLabel={say("Send them there")}
        onConfirm={() => {
          const company = asking!;
          answered();
          choose(company);
        }}
        onClose={answered}
      >
        {asking && COMPANIES[asking].asks}
      </ConfirmDialog>
    </div>
  );
}

/** The voices on this computer. Nothing is chosen between them: each has its languages, and the language PM is
 *  in decides. */
function Here({
  status,
  onSound,
  onDownload,
  onStop,
  onRemove,
}: {
  status: VoiceStatus;
  onSound: (sound: [string, number]) => void;
  onDownload: (id: string) => void;
  onStop: () => void;
  onRemove: (voice: VoicePack) => void;
}) {
  const { voices, aloud, job } = status;
  // The engine is the one that listens too. A model that is here and can't be used has none.
  const noEngine = !status.ready && status.models.some((m) => m.id === status.model && m.whole);
  const needed = voices.find(speaks);
  return (
    <div data-help="settings-voice-aloud-here">
      <div className="flex items-center gap-1 px-2 text-xs font-medium text-ink3">
        {say("Voices")}
        <Explain title={say("Which one does PM speak with?")}>
          <p>
            {say(
              "With the one that knows the language PM is in. You only need that one. Each comes from Hugging Face, once, when you press Download, and then runs in a process of its own that PM keeps off the internet.",
            )}
          </p>
        </Explain>
      </div>
      {voices.map((v) => {
        const ready = v.whole && !noEngine;
        const women = v.sounds.filter((s) => s.woman);
        return (
          <WeightsRow
            key={v.id}
            weights={v}
            ready={ready}
            job={job}
            mark={v === needed ? say("For your language") : undefined}
            what={say(
              "Voices by {maker}. {about} They use about {formatBytes} of memory while PM speaks, and give it back a few minutes after.",
              {
                maker: v.maker,
                about: v.about,
                formatBytes: formatBytes(v.memoryMb * 1024 * 1024),
              },
            )}
            about={v.about}
            onDownload={() => onDownload(v.id)}
            onStop={onStop}
            onRemove={() => onRemove(v)}
          >
            {ready && (
              <label className="mt-2 flex items-center gap-2 text-xs text-ink3">
                {say("Sounds like")}
                <Select
                  compact
                  value={aloud.sounds[v.id]}
                  onChange={(e) => onSound([v.id, Number(e.target.value)])}
                >
                  {v.sounds.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.woman
                        ? say("Woman {n}", { n: women.indexOf(s) + 1 })
                        : say("Man {n}", {
                            n: v.sounds.filter((other) => !other.woman).indexOf(s) + 1,
                          })}
                    </option>
                  ))}
                </Select>
              </label>
            )}
          </WeightsRow>
        );
      })}
    </div>
  );
}

function OpenRouterVoices({
  chosen,
  onChoose,
  sample,
}: {
  chosen: VoiceOnlineChoice | null;
  onChoose: (voice: VoiceOnlineChoice) => void;
  sample: Sample;
}) {
  const from = useOnlineList(fromOpenRouter);
  const model = from.list?.find((m) => m.id === chosen?.model);
  // PM counts the cost with the price it has kept, so that follows the list.
  const now = chosen && model?.voices.some((v) => v.id === chosen.voice) ? model : null;
  const isOld =
    now !== null &&
    now.usdPerThousand !== null &&
    (now.usdPerThousand !== chosen?.usdPerThousand ||
      String(now.speeds) !== String(chosen?.speeds));
  const renew = useRef(() => {});
  useEffect(() => {
    renew.current = () => {
      const fresh = now && chosenOf(now, chosen?.voice);
      if (fresh) onChoose(fresh);
    };
  });
  useEffect(() => {
    if (isOld) renew.current();
  }, [isOld]);
  return (
    <>
      <OnlineModels
        group="voice-aloud-model"
        label={say("OpenRouter’s models that read aloud")}
        heading={say("Voice model")}
        explain={
          <Explain title={say("Which models are listed?")}>
            <p>
              {say(
                "Those that OpenRouter offers for reading aloud with zero data retention: the company that runs the model keeps nothing of what it reads. The ones that are quick and know all of PM’s languages come first.",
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
        chosen={chosen?.model ?? null}
        onChoose={(m) => {
          const voice = chosenOf(m, chosen?.voice);
          if (voice) onChoose(voice);
        }}
        price={priceOf}
        about={(m) =>
          m.languages.length > 0 && !m.languages.some((l) => l.slice(0, 2) === ownLanguage())
            ? say("Not made for your language.")
            : undefined
        }
        none={say("OpenRouter offers no voice with zero data retention right now.")}
      />
      {model && chosen && (
        <VoicePicker
          key={model.id}
          model={model}
          chosen={chosen}
          onChoose={onChoose}
          sample={sample}
          preview={(voice) => ({ voice: { openrouter: chosenOf(model, voice.id) } })}
        >
          <p className="px-2 pt-1 text-xs text-ink4">
            {say("A preview is charged to your key like an answer: a fraction of a cent.")}
          </p>
        </VoicePicker>
      )}
    </>
  );
}

/** ElevenLabs has one model for this, so only its voices are chosen. */
function ElevenLabsVoices({
  chosen,
  onChoose,
  sample,
}: {
  chosen: VoiceOnlineChoice | null;
  onChoose: (voice: VoiceOnlineChoice) => void;
  sample: Sample;
}) {
  const { list, failed, again } = useOnlineList(fromElevenLabs);
  const model = list?.[0];
  return (
    <>
      {!list && !failed && (
        <p role="status" className="px-2 py-1.5 text-xs text-ink3">
          {say("Loading…")}
        </p>
      )}
      {failed && <ListFailed why={failed} onAgain={again} />}
      {model && (
        <ElevenLabsPicker
          model={model}
          chosen={chosen}
          onChoose={onChoose}
          onAdded={again}
          sample={sample}
          // Its own recording is free. Only one of the account's own can be had say something.
          preview={(voice) =>
            voice.recording
              ? { recording: voice.recording }
              : voice.owner === null
                ? { voice: { elevenlabs: chosenOf(model, voice.id) } }
                : null
          }
        >
          <p className="px-2 pt-1 text-xs text-ink4">
            {[
              say("A preview is ElevenLabs’ own recording of the voice, and free."),
              model.voices.some((v) => !v.recording) &&
                say("A voice without one says PM’s sample, which is charged to your key."),
              priceOf(model) && say("In a talk it costs {price}.", { price: priceOf(model)! }),
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
        </ElevenLabsPicker>
      )}
    </>
  );
}

/** The name of the sample in the voice that is chosen. No voice has it. */
const CHOSEN = " chosen";

/** Some words in the voice that is chosen. */
function Hear({ status, sample }: { status: VoiceStatus; sample: Sample }) {
  const { aloud } = status;
  const { on, heard, failed, play, stop, forget } = sample;
  const silent = aloud.by === "here" && !status.voices.some((v) => v.whole && speaks(v));
  // Another voice, or another speed: what is being said isn't it any more.
  const now = JSON.stringify(aloud);
  const said = useRef(now);
  useEffect(() => {
    if (said.current !== now) {
      stop(CHOSEN);
      forget(CHOSEN);
    }
    said.current = now;
  }, [now, stop, forget]);
  return (
    <>
      <SettingRow
        label={say("How it sounds")}
        description={
          silent
            ? say("Download the voice for your language first. Until then you read the answers.")
            : say("PM says a few sentences in this voice, at this speed.")
        }
      >
        {(a11y) => (
          <Button
            aria-describedby={a11y["aria-describedby"]}
            variant="secondary"
            size="sm"
            disabled={silent}
            onClick={() => (on === CHOSEN ? stop() : play(CHOSEN, { voice: {} }))}
          >
            {on !== CHOSEN ? say("Hear it") : heard ? say("Stop") : say("Coming…")}
          </Button>
        )}
      </SettingRow>
      {failed?.name === CHOSEN && (
        <Callout tone="warning" size="sm" role="alert">
          {failed.why}
        </Callout>
      )}
    </>
  );
}

function Speed({ aloud, onChange }: { aloud: Aloud; onChange: (speed: number) => void }) {
  const online = aloud.by === "openrouter" || aloud.by === "elevenlabs" ? aloud[aloud.by] : null;
  const only = online !== null && online.speeds === null;
  const [from, to] = online?.speeds ?? [0, 2];
  const offered = SPEEDS.filter((s) => s >= from && s <= to);
  // What a voice before this one could do, as near as this one can.
  const now = [...offered].sort((a, b) => Math.abs(a - aloud.speed) - Math.abs(b - aloud.speed))[0];
  return (
    <SettingRow
      label={say("How fast it speaks")}
      description={only ? say("This voice has one speed.") : undefined}
    >
      {(a11y) => (
        <Select
          {...a11y}
          compact
          disabled={only}
          value={only ? 1 : now}
          onChange={(e) => onChange(Number(e.target.value))}
        >
          {(only ? [1] : offered).map((s) => (
            <option key={s} value={s}>
              {s === 1 ? say("Normal") : say("{n} times as fast", { n: s })}
            </option>
          ))}
        </Select>
      )}
    </SettingRow>
  );
}
