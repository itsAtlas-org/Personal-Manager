// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";

import { formatBytes, formatDateOnly } from "../../lib/format";
import {
  setVoiceLanguage,
  setVoiceModel,
  installVoice,
  removeVoice,
  stopVoice,
  tryVoice,
  voiceStatus,
} from "../../lib/ipc";
import type { VoiceJob, VoiceModel, VoiceStatus, VoiceTrial } from "../../lib/types";
import { useDepth } from "../../theme";
import { IngestProgress } from "../IngestProgress";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  SectionInfo,
  SectionLabel,
  Select,
  SettingRow,
} from "../ui";

/** How often the page asks how far a job is. A try shows words as they come, so sooner. */
const ASK_AGAIN = { install: 500, remove: 500, try: 200 } as const;

const PHASES: Record<VoiceJob["phase"], string> = {
  engine: "Setting up the speech engine",
  model: "Downloading the model",
  loading: "Loading the model",
  listening: "Listening to the recording",
};

/** What a try came to, in a sentence. */
const VERDICTS: Record<VoiceTrial["verdict"], string> = {
  keeps_up: "This computer keeps up. Words come as they are said.",
  barely: "This computer only just keeps up. Words may come late while other programs are busy.",
  too_slow: "This computer is too slow for this model. Words would come later and later.",
  wrong_words: "The words came out wrong, so this model doesn't work well on this computer.",
};

/** Settings → Voice (#1268): the speech model on this computer, and whether the computer keeps up with it.
 *  The jobs are the backend's and go on when this page is left; this asks how far they are. */
export function VoiceSettings() {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<VoiceModel | null>(null);

  const run = useCallback((what: () => Promise<VoiceStatus>) => {
    setError(null);
    what()
      .then(setStatus)
      .catch((e) => setError(String(e)));
  }, []);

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

  if (!status) return error ? <Callout tone="danger">{error}</Callout> : null;
  const { job, models } = status;
  const chosen = models.find((m) => m.id === status.model) ?? models[0]!;
  const trouble = error ?? status.trouble;

  return (
    <>
      {trouble && (
        <Callout tone="danger" size="sm" role="alert">
          {trouble}
        </Callout>
      )}

      <div
        id="sec-voice-model"
        data-settings-section
        className="pm-set-section pm-set-rows"
        data-help="settings-voice-model"
      >
        <SectionLabel>Speech model</SectionLabel>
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
        <SettingRow
          label="Language"
          explain={
            <Explain title="Which language should I choose?">
              <p>
                Leave it on automatic if you speak more than one. If the model mistakes your
                language for another, name it here.
              </p>
              <p>
                {chosen.maker} lists the languages under &ldquo;Less accurate&rdquo; as working less
                well than the others.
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
              {chosen.detectsLanguage && <option value="auto">Automatic</option>}
              <Languages of={chosen} rough={false} label="Accurate" />
              <Languages of={chosen} rough label="Less accurate" />
            </Select>
          )}
        </SettingRow>
        <SectionInfo title="Where does my voice go?" helpId="settings-voice-model">
          <p>
            Nowhere: the model runs on this computer, in a process of its own that PM keeps off the
            internet. PM fetches the engine from PyPI and the model from Hugging Face once, when you
            press Download, and tells them nothing about you.
          </p>
          <p>
            PM opens the microphone only when you press it in a text box, shows &ldquo;Listening&rdquo;
            for as long as it is open, and doesn&rsquo;t save the sound.
          </p>
        </SectionInfo>
      </div>

      <div
        id="sec-voice-try"
        data-settings-section
        className="pm-set-section pm-set-rows"
        data-help="settings-voice-try"
      >
        <SectionLabel>Try it on this computer</SectionLabel>
        <Try status={status} onTry={() => run(tryVoice)} onStop={() => run(stopVoice)} />
        <SectionInfo title="What does it measure?" helpId="settings-voice-try">
          <p>
            PM gives the model a short recording of its own at the speed somebody speaks, twice. It
            measures how soon the words come, how far behind they fall, and how many are wrong. Your
            microphone stays off, and you won&rsquo;t hear anything.
          </p>
        </SectionInfo>
      </div>

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.name ?? ""}?`}
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          const { id } = removing!;
          setRemoving(null);
          run(() => removeVoice(id));
        }}
        onClose={() => setRemoving(null)}
      >
        It frees {formatBytes(removing?.here ?? 0)}. You can download it again at any time.
      </ConfirmDialog>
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
            <Explain title={`What is ${m.name}?`}>
              <p>
                A speech model by {m.maker}. {m.about} It uses about{" "}
                {formatBytes(m.memoryMb * 1024 * 1024)} of memory while it listens, and gives it
                back a few minutes after you stop.
              </p>
              <p>
                <Link href={m.licence.url}>{m.licence.name}</Link>: {m.licence.summary}
              </p>
              <p>
                <Link href={m.page}>{m.maker}&rsquo;s own page about it</Link>
              </p>
            </Explain>
          </span>
          <p className="mt-0.5 text-xs text-ink3">
            {ready ? (
              <>
                On this computer, <span className="font-num">{formatBytes(m.bytes)}</span>
              </>
            ) : begun ? (
              <>
                <span className="font-num">
                  {formatBytes(m.here)} of {formatBytes(m.bytes)}
                </span>{" "}
                has come
              </>
            ) : (
              <>
                By {m.maker}, <span className="font-num">{formatBytes(m.bytes)}</span> to download
              </>
            )}
            {showMeta && (
              <>
                {" · "}
                <Link href={m.licence.url}>{m.licence.name}</Link>
                {!m.licence.open && " · its own terms"}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {choice === false && ready && (
            <Button variant="tertiary" size="sm" disabled={busy} onClick={onChoose}>
              Use this one
            </Button>
          )}
          {choice === true && <span className="self-center text-xs text-ink3">In use</span>}
          {job?.kind === "install" ? (
            <Button variant="secondary" size="sm" disabled={job.stopping} onClick={onStop}>
              {job.stopping ? "Stopping…" : "Stop"}
            </Button>
          ) : (
            <>
              {!ready && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={onDownload}>
                  {begun ? "Go on" : "Download"}
                </Button>
              )}
              {m.here > 0 && (
                <Button variant="tertiary" size="sm" disabled={busy} onClick={onRemove}>
                  {job?.kind === "remove" ? "Removing…" : "Remove"}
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
            ? "PM is letting the model listen to a recording."
            : !ready
              ? "Download the model first."
              : trial
                ? VERDICTS[trial.verdict]
                : "See whether this computer keeps up. It takes about half a minute."}
        </p>
        {job ? (
          <Button variant="secondary" size="sm" disabled={job.stopping} onClick={onStop}>
            {job.stopping ? "Stopping…" : "Stop"}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            disabled={!ready || status.job !== null}
            onClick={onTry}
          >
            {trial && ready ? "Try again" : "Try it"}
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
    t.firstWordMs !== null && `first word after ${seconds(t.firstWordMs)}`,
    `at most ${seconds(t.longestDelayMs)} behind`,
    `${(t.coresTenths / 10).toFixed(1)} processor cores`,
    t.memoryBytes !== null && `${formatBytes(t.memoryBytes)} of memory`,
    `${t.wordsWrong} of ${t.words} words wrong`,
  ]
    .filter(Boolean)
    .join(" · ");
}
