// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";

import { PageReading } from "./PageReading";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { formatBytes, formatDateOnly } from "../../lib/format";
import {
  setVoiceLanguage,
  setVoiceModel,
  setVoiceBy,
  setVoiceCloudModel,
  setVoiceTidy,
  installVoice,
  removeVoice,
  stopVoice,
  tryVoice,
  voiceCloudModels,
  voiceStatus,
} from "../../lib/ipc";
import type {
  VoiceBy,
  VoiceCloudModel,
  VoiceJob,
  VoiceModel,
  VoiceStatus,
  VoiceTrial,
} from "../../lib/types";
import { useDepth } from "../../theme";
import { IngestProgress } from "../IngestProgress";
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
} from "../ui";
import { VoiceKey, useVoiceKey } from "./VoiceKey";
import { VoiceTidy } from "./VoiceTidy";
import { say, sayWith } from "../../kit/lib/words";

/** How often the page asks how far a job is. A try shows words as they come, so sooner. */
const ASK_AGAIN = { install: 500, remove: 500, try: 200 } as const;

const PHASES: Record<VoiceJob["phase"], string> = {
  engine: say("Setting up the speech engine"),
  model: say("Downloading the model"),
  loading: say("Loading the model"),
  listening: say("Listening to the recording"),
};

type Company = Exclude<VoiceBy, "here">;

const CHOICES: { value: VoiceBy; label: string; detail: string }[] = [
  { value: "here", label: say("This computer"), detail: say("What you say stays here.") },
  {
    value: "openrouter",
    label: "OpenRouter",
    detail: say("Your voice leaves this computer. The words come when you stop."),
  },
  {
    value: "openai",
    label: "OpenAI",
    detail: say("Your voice leaves this computer. The words come as you speak."),
  },
  {
    value: "elevenlabs",
    label: "ElevenLabs",
    detail: say("Your voice leaves this computer. The words come as you speak."),
  },
];

/** What saying yes to each means. */
const COMPANIES: Record<Company, { name: string; asks: string }> = {
  openrouter: {
    name: "OpenRouter",
    asks: say(
      "From now on, what you say into PM’s text boxes and meetings you record leave this computer: they go to OpenRouter and a company behind it, and are charged to your key. You can change this at any time.",
    ),
  },
  openai: {
    name: "OpenAI",
    asks: say(
      "From now on, what you say into PM’s text boxes and meetings you record leave this computer: they go to OpenAI while you speak, and are charged to your key, at most about $1 for an hour. You can change this at any time.",
    ),
  },
  elevenlabs: {
    name: "ElevenLabs",
    asks: say(
      "From now on, what you say into PM’s text boxes and meetings you record leave this computer: they go to ElevenLabs while you speak, and are charged to your key, about $0.22 for an hour. ElevenLabs may train its models on them, unless you turn that off under Data use in your account there. You can change this at any time.",
    ),
  },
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

/** Settings → Voice (#1268): who turns speech into words, the speech model on this computer, and whether the
 *  computer keeps up with it.
 *  The jobs are the backend's and go on when this page is left; this asks how far they are. */
export function VoiceSettings() {
  const [status, setStatus] = useState<VoiceStatus | null>(useLastRead("voice", null));
  useKeepRead("voice", status);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<VoiceModel | null>(null);
  /** The company that was pressed, until the user has said yes to it. */
  const [asked, setAsking] = useState<Company | null>(null);
  const [key, loadKey] = useVoiceKey();
  /** ElevenLabs was pressed and its key is missing, or the keychain hasn't answered yet. */
  const [keyWanted, setKeyWanted] = useState(false);
  /** Whoever was pressed last, for what takes a while and ends after the user has moved on. */
  const pressed = useRef<VoiceBy>(null);
  /** Its key was removed on this visit. The form stays, because the focus is in it and it says so. */
  const [keyRemoved, setKeyRemoved] = useState(false);
  /** Until PM has the choice: OpenRouter's list may take a while. */
  const [choosing, setChoosing] = useState<VoiceBy | null>(null);

  const run = useCallback((what: () => Promise<VoiceStatus>, then?: () => void) => {
    setError(null);
    what()
      .then(setStatus)
      .catch((e) => setError(String(e)))
      .finally(then);
  }, []);
  const choose = (by: VoiceBy) => {
    setChoosing(by);
    run(
      () => setVoiceBy(by),
      () => setChoosing(null),
    );
  };

  const press = (by: VoiceBy) => {
    pressed.current = by;
    const missing = by === "elevenlabs" && key?.key !== "present";
    setKeyWanted(missing);
    // Back to who it was all along.
    if (by === status?.by) return;
    if (by === "here") choose(by);
    else if (!missing) setAsking(by);
  };

  useEffect(() => run(voiceStatus), [run]);

  // Once more after every answer, while something runs.
  useEffect(() => {
    if (!status?.job) return;
    const later = setTimeout(() => {
      // A miss keeps what is shown, and asks again.
      voiceStatus()
        .then(setStatus)
        .catch(() => setStatus((s) => s && { ...s }));
    }, ASK_AGAIN[status.job.kind]);
    return () => clearTimeout(later);
  }, [status]);

  if (!status)
    return error ? <Callout tone="danger">{error}</Callout> : <PageReading tab="voice" />;
  const { job, models } = status;
  const chosen = models.find((m) => m.id === status.model) ?? models[0]!;
  const isGoodAt = (m: VoiceModel) =>
    m.languages.some((l) => l.code === status.language && !l.rough);
  /** One that knows the chosen language well where the chosen model doesn't. */
  const better =
    status.by === "here" && status.language !== "auto" && !isGoodAt(chosen)
      ? models.find(isGoodAt)
      : undefined;
  // The model that tells voices apart is Meetings' matter.
  const others = (id: string | null | undefined) => id === status.speakers.id;
  const trouble = error ?? (others(status.troubleWith) ? null : status.trouble);
  const hasKey = key?.key === "present";
  // Where the keychain answers late, the key was there all along.
  const asking = asked ?? (keyWanted && hasKey && status.by !== "elevenlabs" ? "elevenlabs" : null);
  const answered = () => {
    setAsking(null);
    setKeyWanted(false);
  };

  return (
    <>
      {trouble && (
        <Callout tone="danger" size="sm" role="alert">
          {trouble}
        </Callout>
      )}

      <div
        id="sec-voice-by"
        data-settings-section
        className="pm-set-section pm-set-rows"
        data-help="settings-voice-by"
      >
        <SectionLabel>{say("Who writes down what you say")}</SectionLabel>
        <div role="radiogroup" aria-label={say("Who writes down what you say")}>
          {CHOICES.map(({ value, label, detail }) => (
            <RadioChoice
              key={value}
              name="voice-by"
              value={value}
              // What was pressed, also while its question or its key is open.
              current={choosing ?? asking ?? (keyWanted ? "elevenlabs" : status.by)}
              onSelect={press}
              label={label}
              detail={detail}
              note={
                value === "elevenlabs" && keyWanted && !hasKey && status.by !== "elevenlabs"
                  ? status.by === "here"
                    ? say(
                        "Save a key below to use it. Until then, this computer writes down what you say.",
                      )
                    : say(
                        "Save a key below to use it. Until then, {name} writes down what you say.",
                        { name: COMPANIES[status.by].name },
                      )
                  : undefined
              }
              disabled={choosing !== null}
            />
          ))}
        </div>
        {status.by === "openrouter" && (
          <CloudModel
            chosen={status.cloudModel}
            onChoose={(id) => run(() => setVoiceCloudModel(id))}
          />
        )}
        {(status.by === "elevenlabs" ||
          keyWanted ||
          keyRemoved ||
          (key && key.key !== "absent")) && (
          <VoiceKey
            state={key}
            wanted={keyWanted}
            onChanged={loadKey}
            onSaved={() => {
              setKeyWanted(false);
              const still = (pressed.current ?? "elevenlabs") === "elevenlabs";
              if (still && status.by !== "elevenlabs") setAsking("elevenlabs");
            }}
            onRemoved={(now) => {
              setKeyWanted(false);
              setKeyRemoved(true);
              setStatus(now);
            }}
          />
        )}
        <SettingRow
          label={say("Language")}
          explain={
            <Explain title={say("Which language should I choose?")}>
              <p>
                {say(
                  "Leave it on automatic if you speak more than one. If your language is mistaken for another, name it here.",
                )}
              </p>
              <p>
                {say(
                  "{maker} lists the languages under “Less accurate” as working less well than the others.",
                  { maker: chosen.maker },
                )}
              </p>
            </Explain>
          }
        >
          {(a11y) => (
            <Select
              {...a11y}
              compact
              value={status.language}
              onChange={(e) => {
                const language = e.target.value;
                run(() => setVoiceLanguage(language));
              }}
            >
              {chosen.detectsLanguage && <option value="auto">{say("Automatic")}</option>}
              <Languages of={chosen} rough={false} label={say("Accurate")} />
              <Languages of={chosen} rough label={say("Less accurate")} />
            </Select>
          )}
        </SettingRow>
        {better && (
          <p className="mt-1 text-xs text-ink3">
            {say(
              "{name} writes this language down more accurately. It is in the list of speech models below.",
              { name: better.name },
            )}
          </p>
        )}
        <SectionInfo title={say("Where does my voice go?")} helpId="settings-voice-by">
          <p>
            {sayWith("<b>This computer:</b> nowhere. The model below does the work.", {
              b: (c) => <b>{c}</b>,
            })}
          </p>
          <p>
            {sayWith(
              "<b>OpenRouter:</b> what you say goes out as a recording when you stop. Of a meeting, and of anything else longer than about two minutes, pieces go out while you speak. PM asks for zero data retention every time, as in chat, and lists only models that offer it.",
              { b: (c) => <b>{c}</b> },
            )}
          </p>
          <p>
            {sayWith(
              "<b>OpenAI:</b> what you say goes out while you speak, with your own key. OpenAI says it doesn’t train on it, and may keep it for up to 30 days to look for misuse.",
              { b: (c) => <b>{c}</b> },
            )}
          </p>
          <p>
            {sayWith(
              "<b>ElevenLabs:</b> what you say goes out while you speak, with your own key. ElevenLabs keeps it as your account there says, and may train its models on it unless you turn that off: look for Data use under Terms and Privacy. Only its enterprise accounts can have nothing kept.",
              { b: (c) => <b>{c}</b> },
            )}
          </p>
          <p>
            {say(
              "PM opens the microphone only when you press it in a text box or record a meeting, and shows “Listening” or “Recording” for as long as it is open. It never saves the sound of what you say into a text box. A meeting’s is deleted once it is written down, unless you keep it.",
            )}
          </p>
          <p>
            {say(
              "What a company charges is in Usage, and your daily limit for it counts here too.",
            )}
          </p>
        </SectionInfo>
      </div>

      <VoiceTidy on={status.tidy} onChange={(on) => run(() => setVoiceTidy(on))} />

      <div
        id="sec-voice-model"
        data-settings-section
        className="pm-set-section pm-set-rows"
        data-help="settings-voice-model"
      >
        <SectionLabel>{say("Speech model on this computer")}</SectionLabel>
        {others(job?.model) && (
          <p role="status" className="text-xs text-ink3">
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
            choice={models.length > 1 ? m.id === chosen.id : null}
            job={job?.model === m.id && job.kind !== "try" ? job : null}
            busy={job !== null}
            onChoose={() => run(() => setVoiceModel(m.id))}
            onDownload={() => run(() => installVoice(m.id))}
            onStop={() => run(stopVoice)}
            onRemove={() => setRemoving(m)}
          />
        ))}
        <SectionInfo title={say("What does Download fetch?")} helpId="settings-voice-model">
          <p>
            {say(
              "The speech engine from PyPI and the model from Hugging Face, once, when you press it. PM tells them nothing about you. The model then runs in a process of its own that PM keeps off the internet.",
            )}
          </p>
        </SectionInfo>
      </div>

      <div
        id="sec-voice-try"
        data-settings-section
        className="pm-set-section pm-set-rows"
        data-help="settings-voice-try"
      >
        <SectionLabel>{say("Try it on this computer")}</SectionLabel>
        <Try status={status} onTry={() => run(tryVoice)} onStop={() => run(stopVoice)} />
        <SectionInfo title={say("What does it measure?")} helpId="settings-voice-try">
          <p>
            {say(
              "PM gives the model a short recording of its own at the speed somebody speaks, twice. It measures how soon the words come, how far behind they fall, and how many are wrong. Your microphone stays off, and you won’t hear anything.",
            )}
          </p>
        </SectionInfo>
      </div>

      <ConfirmDialog
        open={asking !== null}
        title={say("Send your voice to {x}?", { x: asking ? COMPANIES[asking].name : "" })}
        confirmLabel={say("Send it there")}
        onConfirm={() => {
          const by = asking!;
          answered();
          choose(by);
        }}
        onClose={answered}
      >
        {asking && COMPANIES[asking].asks}
      </ConfirmDialog>

      <ConfirmDialog
        open={removing !== null}
        title={say("Remove {x}?", { x: removing?.name ?? "" })}
        confirmLabel={say("Remove")}
        danger
        onConfirm={() => {
          const { id } = removing!;
          setRemoving(null);
          run(() => removeVoice(id));
        }}
        onClose={() => setRemoving(null)}
      >
        {say("It frees {formatBytes}. You can download it again at any time.", {
          formatBytes: formatBytes(removing?.here ?? 0),
        })}
      </ConfirmDialog>
    </>
  );
}

/** OpenRouter's speech models, for whoever wants another than the one PM took. */
function CloudModel({
  chosen,
  onChoose,
}: {
  chosen: string | null;
  onChoose: (id: string) => void;
}) {
  const [models, setModels] = useState<VoiceCloudModel[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    voiceCloudModels()
      .then(setModels)
      .catch((e) => setFailed(String(e)));
  }, []);
  useEffect(load, [load]);
  const known = models?.some((m) => m.id === chosen);
  return (
    <>
      <SettingRow
        label={say("OpenRouter's model")}
        explain={
          <Explain title={say("Which models are listed?")}>
            <p>
              {say(
                "Those OpenRouter offers for speech with zero data retention. They differ in price and in the languages they know: OpenRouter’s own pages say how.",
              )}
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Select
            {...a11y}
            compact
            value={chosen ?? ""}
            disabled={!models}
            onChange={(e) => onChoose(e.target.value)}
          >
            {!known && (
              <option value={chosen ?? ""}>
                {chosen ?? (models || failed ? say("None yet") : say("Loading…"))}
              </option>
            )}
            {models?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        )}
      </SettingRow>
      {failed && (
        <Callout tone="warning" size="sm" role="alert">
          {failed}{" "}
          <Button variant="tertiary" size="xs" onClick={load}>
            {say("Try again")}
          </Button>
        </Callout>
      )}
      {models?.length === 0 && (
        <p className="text-xs text-ink3">
          {say("OpenRouter offers no speech model with zero data retention right now.")}
        </p>
      )}
    </>
  );
}

function ModelRow({
  model: m,
  ready,
  choice,
  job,
  busy,
  onChoose,
  onDownload,
  onStop,
  onRemove,
}: {
  model: VoiceModel;
  ready: boolean;
  /** Whether it is the chosen one, or null while there is nothing to choose between. */
  choice: boolean | null;
  job: VoiceJob | null;
  busy: boolean;
  onChoose: () => void;
  onDownload: () => void;
  onStop: () => void;
  onRemove: () => void;
}) {
  const { showMeta } = useDepth();
  const begun = m.here > 0 && !m.whole;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <span className="flex items-center gap-1 text-sm font-medium text-ink">
            {m.name}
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
          </span>
          <p className="mt-0.5 text-xs text-ink3">
            {ready ? (
              <>
                {sayWith("On this computer, <span>{bytes}</span>", {
                  span: (c) => <span className="font-num">{c}</span>,
                  bytes: formatBytes(m.bytes),
                })}
              </>
            ) : begun ? (
              <>
                <span className="font-num">
                  {say("{here} of {bytes}", {
                    here: formatBytes(m.here),
                    bytes: formatBytes(m.bytes),
                  })}
                </span>{" "}
                {say("has come")}
              </>
            ) : (
              <>
                {sayWith("By {maker}, <span>{bytes}</span> to download", {
                  maker: m.maker,
                  span: (c) => <span className="font-num">{c}</span>,
                  bytes: formatBytes(m.bytes),
                })}
              </>
            )}
            {showMeta && (
              <>
                {" · "}
                <Link href={m.licence.url}>{m.licence.name}</Link>
                {!m.licence.open ? ` ${say("· its own terms")}` : ""}
              </>
            )}
          </p>
          {choice !== null && <p className="mt-0.5 max-w-prose text-xs text-ink3">{m.about}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {choice === false && ready && (
            <Button variant="tertiary" size="sm" disabled={busy} onClick={onChoose}>
              {say("Use this one")}
            </Button>
          )}
          {choice === true && (
            <span className="self-center text-xs text-ink3">{say("In use")}</span>
          )}
          {job?.kind === "install" ? (
            <Button variant="secondary" size="sm" disabled={job.stopping} onClick={onStop}>
              {job.stopping ? say("Stopping…") : say("Stop")}
            </Button>
          ) : (
            <>
              {!ready && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={onDownload}>
                  {begun ? say("Go on") : say("Download")}
                </Button>
              )}
              {m.here > 0 && (
                <Button variant="tertiary" size="sm" disabled={busy} onClick={onRemove}>
                  {job?.kind === "remove" ? say("Removing…") : say("Remove")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {job?.kind === "install" && <JobProgress job={job} />}
    </div>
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
    <div className="mt-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p role="status" className="min-w-0 max-w-prose text-sm text-ink2">
          {job
            ? say("PM is letting the model listen to a recording.")
            : !ready
              ? say("Download the model first.")
              : trial
                ? VERDICTS[trial.verdict]
                : say("See whether this computer keeps up. It takes about half a minute.")}
        </p>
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
    </div>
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

function Languages({ of, rough, label }: { of: VoiceModel; rough: boolean; label: string }) {
  const these = of.languages.filter((l) => l.rough === rough);
  if (these.length === 0) return null;
  return (
    <optgroup label={label}>
      {these.map((l) => (
        <option key={l.code} value={l.code}>
          {l.name}
        </option>
      ))}
    </optgroup>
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
