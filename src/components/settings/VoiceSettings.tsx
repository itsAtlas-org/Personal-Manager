// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState, Fragment, type ReactNode } from "react";

import { PageReading } from "./PageReading";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { formatBytes } from "../../lib/format";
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
  voiceStatus,
} from "../../lib/ipc";
import type { VoiceBy, VoiceModel, VoiceStatus, VoiceWeights } from "../../lib/types";
import {
  Callout,
  ConfirmDialog,
  Explain,
  RadioChoice,
  SectionInfo,
  SectionLabel,
  Select,
  SettingRow,
} from "../ui";
import { VoiceAloud } from "./VoiceAloud";
import { VoiceCloudModels } from "./VoiceCloudModels";
import { VoiceHere } from "./VoiceHere";
import { VoiceKey, useVoiceKey } from "./VoiceKey";
import { VoiceOwn } from "./VoiceOwn";
import { VoiceTidy } from "./VoiceTidy";
import { say, sayWith } from "../../kit/lib/words";

/** How often the page asks how far a job is. A try shows words as they come, so sooner. */
const ASK_AGAIN = { install: 500, remove: 500, try: 200 } as const;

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
      "From now on, what you say into PM’s text boxes, what you say to the assistant in a talk, and meetings you record leave this computer: they go to OpenRouter and a company behind it, and are charged to your key. You can change this at any time.",
    ),
  },
  openai: {
    name: "OpenAI",
    asks: say(
      "From now on, what you say into PM’s text boxes, what you say to the assistant in a talk, and meetings you record leave this computer: they go to OpenAI while you speak, and are charged to your key, at most about $1 for an hour. You can change this at any time.",
    ),
  },
  elevenlabs: {
    name: "ElevenLabs",
    asks: say(
      "From now on, what you say into PM’s text boxes, what you say to the assistant in a talk, and meetings you record leave this computer: they go to ElevenLabs while you speak, and are charged to your key, about $0.22 for an hour. ElevenLabs may train its models on them, unless you turn that off under Data use in your account there. You can change this at any time.",
    ),
  },
};

/** Settings → Voice (#1268): who turns speech into words, with what belongs to each choice right beneath it, and
 *  who reads the assistant's answers aloud (VoiceAloud).
 *  The jobs are the backend's and go on when this page is left; this asks how far they are. */
export function VoiceSettings() {
  const [status, setStatus] = useState<VoiceStatus | null>(useLastRead("voice", null));
  useKeepRead("voice", status);
  const [error, setError] = useState<string | null>(null);
  /** The same of PM's own voice, which is shown where that is chosen. */
  const [aloudError, setAloudError] = useState<string | null>(null);
  /** And of the user's own. */
  const [ownError, setOwnError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<VoiceWeights | null>(null);
  /** The company that was pressed, until the user has said yes to it. */
  const [asked, setAsking] = useState<Company | null>(null);
  const [key, loadKey] = useVoiceKey();
  /** ElevenLabs was pressed and its key is missing, or the keychain hasn't answered yet. */
  const [keyWanted, setKeyWanted] = useState(false);
  /** The same of who reads aloud, further down. */
  const [keyWantedAloud, setKeyWantedAloud] = useState(false);
  /** Whoever was pressed last, for what takes a while and ends after the user has moved on. */
  const pressed = useRef<VoiceBy>(null);
  /** Its key was removed on this visit. The form stays, because the focus is in it and it says so. */
  const [keyRemoved, setKeyRemoved] = useState(false);
  /** Until PM has the choice: OpenRouter's list may take a while. */
  const [choosing, setChoosing] = useState<VoiceBy | null>(null);

  const run = useCallback(
    (what: () => Promise<VoiceStatus>, then?: () => void, failed = setError) => {
      failed(null);
      what()
        .then(setStatus)
        .catch((e) => failed(String(e)))
        .finally(then);
    },
    [],
  );
  const runAloud = (what: () => Promise<VoiceStatus>, then?: () => void) =>
    run(what, then, setAloudError);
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
  const isVoice = (id: string | null) => status.voices.some((v) => v.id === id);
  const isOwn = status.troubleWith === status.ownVoice.id;
  // The model that tells voices apart is Meetings' matter.
  const elsewhere =
    isVoice(status.troubleWith) || isOwn || status.troubleWith === status.speakers.id;
  const trouble = error ?? (elsewhere ? null : status.trouble);
  const aloudTrouble = aloudError ?? (isVoice(status.troubleWith) ? status.trouble : null);
  const hasKey = key?.key === "present";
  // Where the keychain answers late, the key was there all along.
  const asking = asked ?? (keyWanted && hasKey && status.by !== "elevenlabs" ? "elevenlabs" : null);
  const answered = () => {
    setAsking(null);
    setKeyWanted(false);
  };

  const kept = models.filter((m) => m.here > 0);
  const hereOpen = status.by === "here" || models.some((m) => m.id === job?.model);
  const note = (by: VoiceBy) => {
    if (by === "here" && !hereOpen && kept.length > 0)
      return say("{names} is still here, {size}. Choose this to use it or remove it.", {
        names: kept.map((m) => m.name).join(", "),
        size: formatBytes(kept.reduce((sum, m) => sum + m.here, 0)),
      });
    if (by !== "elevenlabs" || !keyWanted || hasKey || status.by === "elevenlabs") return undefined;
    return status.by === "here"
      ? say("Save a key below to use it. Until then, this computer writes down what you say.")
      : say("Save a key below to use it. Until then, {name} writes down what you say.", {
          name: COMPANIES[status.by].name,
        });
  };
  /** The key is one for both, listening and reading aloud, so its form is on the page once. */
  const keyHere =
    status.by === "elevenlabs" || keyWanted || keyRemoved || (key !== null && key.key !== "absent");
  const keyForm = (wanted: boolean, onSaved: () => void) => (
    <VoiceKey
      state={key}
      wanted={wanted}
      onChanged={loadKey}
      onSaved={onSaved}
      onRemoved={(now) => {
        setKeyWanted(false);
        setKeyRemoved(true);
        setStatus(now);
      }}
    />
  );
  /** What belongs to a choice, right beneath it. */
  const panels: Partial<Record<VoiceBy, ReactNode>> = {
    here: hereOpen && (
      <VoiceHere
        status={status}
        chosen={chosen}
        onChoose={(id) => run(() => setVoiceModel(id))}
        onDownload={(id) => run(() => installVoice(id))}
        onStop={() => run(stopVoice)}
        onRemove={setRemoving}
        onTry={() => run(tryVoice)}
      />
    ),
    openrouter: status.by === "openrouter" && (
      <VoiceCloudModels
        chosen={status.cloudModel}
        onChoose={(id) => run(() => setVoiceCloudModel(id))}
      />
    ),
    elevenlabs:
      keyHere &&
      keyForm(keyWanted, () => {
        setKeyWanted(false);
        // Nobody pressed it here when the key was for reading aloud.
        const still = pressed.current ? pressed.current === "elevenlabs" : !keyWantedAloud;
        if (still && status.by !== "elevenlabs") setAsking("elevenlabs");
      }),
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
        <div role="group" aria-label={say("Who writes down what you say")}>
          {CHOICES.map(({ value, label, detail }) => (
            <Fragment key={value}>
              <RadioChoice
                name="voice-by"
                value={value}
                // What was pressed, also while its question or its key is open.
                current={choosing ?? asking ?? (keyWanted ? "elevenlabs" : status.by)}
                onSelect={press}
                label={label}
                detail={detail}
                note={note(value)}
                disabled={choosing !== null}
              />
              {panels[value] && <div className="mb-3 pl-6">{panels[value]}</div>}
            </Fragment>
          ))}
        </div>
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
              "{name} writes this language down more accurately. It is in the list of speech models above.",
              { name: better.name },
            )}
          </p>
        )}
        <SectionInfo title={say("Where does my voice go?")} helpId="settings-voice-by">
          <p>
            {sayWith("<b>This computer:</b> nowhere. The speech model you chose does the work.", {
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
              "PM opens the microphone only when you press it in a text box, record a meeting or begin a live talk, and shows “Listening” or “Recording” for as long as it is open. In a talk it opens again after each answer, until you pause or end the talk. PM never saves the sound of what you say into a text box or in a talk. A meeting’s is deleted once it is written down, unless you keep it.",
            )}
          </p>
          <p>
            {say(
              "What a company charges is in Usage, and your daily limit for it counts here too.",
            )}
          </p>
        </SectionInfo>
      </div>

      <VoiceAloud
        status={status}
        run={runAloud}
        trouble={aloudTrouble}
        hasKey={hasKey}
        // One question at a time.
        waiting={asking !== null}
        keyForm={
          keyHere ? (
            <p className="px-2 text-xs text-ink3">
              {say("Save a key for ElevenLabs above to use its voices.")}
            </p>
          ) : (
            // Saved here, it asks by itself whether the answers may go there.
            keyForm(keyWantedAloud, () => setKeyWantedAloud(false))
          )
        }
        onKeyWanted={setKeyWantedAloud}
        onDownload={(id) => runAloud(() => installVoice(id))}
        onStop={() => runAloud(stopVoice)}
        onRemove={setRemoving}
      />

      <VoiceOwn
        status={status}
        run={(what, then) => run(what, then, setOwnError)}
        trouble={ownError ?? (isOwn ? status.trouble : null)}
      />

      <VoiceTidy on={status.tidy} onChange={(on) => run(() => setVoiceTidy(on))} />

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
          (isVoice(id) ? runAloud : run)(() => removeVoice(id));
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
