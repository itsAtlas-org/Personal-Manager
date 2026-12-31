// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Meetings tab (#1271), there while the Meetings mod runs: record a meeting, see the words come, and
// open the document it becomes. The recording is Rust's and goes on when this page is left; the sign for it
// is in the title bar (RecordingSign), which also follows it for this page.

import { useEffect, useState, type ReactNode } from "react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";

import {
  deleteMeeting,
  deleteMeetingSound,
  saveMeetingSound,
  startMeeting,
  stopMeeting,
  voiceStatus,
  writeMeeting,
} from "../../lib/ipc";
import { clock, showMeeting, useMeeting } from "../../lib/recording";
import { useReader } from "../../lib/reader";
import type { Meeting, VoiceStatus } from "../../lib/types";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  Field,
  Input,
  Progress,
  SettingRow,
  Toggle,
} from "../ui";
import { MeetingLines } from "./MeetingLines";
import { PillSwitches } from "./PillSwitches";
import { SpeakerSwitch } from "./SpeakerSwitch";
import { say, sayWith } from "../../kit/lib/words";

/** Words that are this many seconds behind are worth saying. */
const LATE = 30;

const COMPANIES = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  elevenlabs: "ElevenLabs",
} as const;

interface Props {
  /** The Background model, which writes the summary. Null when there is none. */
  backgroundModel: string | null;
  onOpenVoice: () => void;
}

export function MeetingsView({ backgroundModel, onOpenVoice }: Props) {
  const meeting = useMeeting();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run: Run = (what, show = showMeeting) => {
    setError(null);
    setBusy(true);
    what()
      .then(show)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="pm-people-head flex items-center gap-1.5 border-b border-border px-6 py-3">
        <div className="flex items-center gap-1.5" data-help="nav-meetings">
          <h1 className="pm-h1 pm-people-title">{say("Meetings")}</h1>
          <Explain title={say("What does PM record?")}>
            <p>
              {say(
                "What your microphone hears and, if you leave that on, what this computer plays: the others in an online call, but also music or a video. Wear headphones in a call if you can, and turn on “I wear headphones”. Your microphone then hears only you, and PM gets both sides best, also when you speak at the same time.",
              )}
            </p>
            <p>
              {say(
                "It goes on when you use the rest of PM, and stops when nobody has spoken for 15 minutes. A video, or anything else with speech in it, counts as somebody speaking, and music may too, so press Stop when the meeting is over.",
              )}
            </p>
            <p>
              {say(
                "The sound is kept encrypted on this computer until the document is there, then deleted unless you chose to keep it. Speech models make mistakes, so check names and figures.",
              )}
            </p>
          </Explain>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-5">
          {error && (
            <Callout tone="danger" size="sm" role="alert">
              {error}
            </Callout>
          )}
          {meeting?.stage === "recording" && <Recording meeting={meeting} busy={busy} run={run} />}
          {meeting && meeting.stage in DOING && <Writing meeting={meeting} run={run} />}
          {meeting?.stage === "stuck" && <Stuck meeting={meeting} busy={busy} run={run} />}
          {meeting?.stage === "done" && <Done meeting={meeting} busy={busy} run={run} />}
          {(meeting?.stage === "none" || (meeting?.stage === "done" && !meeting.sound)) && (
            <Begin
              busy={busy}
              run={run}
              backgroundModel={backgroundModel}
              onOpenVoice={onOpenVoice}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Does it, and shows what comes of it unless `show` says otherwise. */
type Run = (what: () => Promise<Meeting>, show?: (meeting: Meeting) => void) => void;

/** What it answers may be older than what PM has told since: the words can be there by then. */
const toldAnyway = () => {};

function Begin({ busy, run, backgroundModel, onOpenVoice }: { busy: boolean; run: Run } & Props) {
  const [name, setName] = useState("");
  const [summary, setSummary] = useState(false);
  const [keep, setKeep] = useState(false);
  const [speakers, setSpeakers] = useState(true);
  const [computer, setComputer] = useState(true);
  // PM can't tell, and with loudspeakers a wrong yes writes the others down twice.
  const [headphones, setHeadphones] = useState(false);
  const [voice, setVoice] = useState<VoiceStatus | null>(null);
  useEffect(() => {
    let left = false;
    const ask = () => {
      voiceStatus()
        .then((status) => !left && setVoice(status))
        .catch(() => {});
    };
    ask();
    // Somebody comes back from Settings, which covers this page and doesn't take it away.
    window.addEventListener("focusin", ask);
    return () => {
      left = true;
      window.removeEventListener("focusin", ask);
    };
  }, []);

  const company = voice && voice.by !== "here" ? COMPANIES[voice.by] : null;
  const missing = voice !== null && voice.by === "here" && !voice.ready;
  return (
    <form
      className="flex flex-col gap-4"
      data-help="meetings-record"
      onSubmit={(e) => {
        e.preventDefault();
        const as = {
          name,
          keepSound: keep,
          summary: summary && backgroundModel !== null,
          speakers,
          computer,
          headphones: computer && headphones,
        };
        run(() => startMeeting(as));
      }}
    >
      {missing && (
        <Callout
          tone="info"
          size="md"
          body="ink"
          className="flex items-center justify-between gap-3"
        >
          <span>{say("PM needs a speech model to write a meeting down.")}</span>
          <Button type="button" variant="secondary" size="sm" onClick={onOpenVoice}>
            {say("Choose one")}
          </Button>
        </Callout>
      )}
      <Field label={say("Name")}>
        {(a11y) => (
          <Input
            {...a11y}
            value={name}
            maxLength={120}
            placeholder={say("The date and time, if you leave this empty")}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <div>
        <SettingRow
          label={say("Record what this computer plays too")}
          description={
            onMac()
              ? say("For an online call: PM then hears the others as well as you.")
              : say(
                  "For an online call: PM then hears the others as well as you. The call has to use the same loudspeakers or headphones as this computer.",
                )
          }
        >
          {(a11y) => <Toggle {...a11y} checked={computer} onChange={setComputer} />}
        </SettingRow>
        {computer && (
          <SettingRow
            label={say("I wear headphones")}
            description={say(
              "Your microphone then stays at full volume. Without headphones it hears the others too, so PM turns it down while they speak.",
            )}
          >
            {(a11y) => <Toggle {...a11y} checked={headphones} onChange={setHeadphones} />}
          </SettingRow>
        )}
        <SpeakerSwitch
          on={speakers}
          onChange={setSpeakers}
          computer={computer}
          voice={voice}
          onVoice={setVoice}
        />
        <SettingRow
          label={say("Write a summary too")}
          description={
            backgroundModel
              ? say("{backgroundModel} reads all of the words for it.", { backgroundModel })
              : say("Needs a Background model, in Settings under AI & Models.")
          }
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={summary && backgroundModel !== null}
              disabled={backgroundModel === null}
              onChange={setSummary}
            />
          )}
        </SettingRow>
        <SettingRow
          label={say("Keep the sound")}
          description={say("Otherwise PM deletes it once the document is there.")}
        >
          {(a11y) => <Toggle {...a11y} checked={keep} onChange={setKeep} />}
        </SettingRow>
        <PillSwitches />
      </div>
      <Callout tone="warning" size="md" body="ink">
        {say("Tell everyone first that you are recording. In many places they have to agree.")}
      </Callout>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy || missing}>
          {busy ? say("Opening the microphone…") : say("Record")}
        </Button>
        {voice && !missing && (
          <span className="text-xs text-ink3">
            {company
              ? say("The sound goes to {company}, which writes it down.", { company })
              : say("It is written down on this computer.")}
          </span>
        )}
      </div>
    </form>
  );
}

function Recording({ meeting, busy, run }: { meeting: Meeting; busy: boolean; run: Run }) {
  return (
    <section
      className="flex flex-col gap-4"
      aria-label={say("The recording")}
      data-help="meetings-record"
    >
      <h2 className="font-head text-lg text-ink [overflow-wrap:anywhere]">{meeting.title}</h2>
      <div className="flex flex-wrap items-center gap-4">
        <span className="font-num text-3xl text-ink">{clock(meeting.seconds)}</span>
        <Meter level={meeting.level} />
        <span className="flex-1" />
        <Button variant="primary" disabled={busy} onClick={() => run(stopMeeting)}>
          {say("Stop")}
        </Button>
        <Delete run={run} />
      </div>
      <Heard computer={meeting.computer} />
      {meeting.why && (
        <Callout tone="warning" size="sm" body="ink" role="status">
          {meeting.why}
        </Callout>
      )}
      <Words meeting={meeting} empty={say("The words appear here as they are said.")} />
      {!meeting.why && meeting.behind > LATE && (
        <p className="text-xs text-ink3">
          {sayWith(
            "The words are <span>{behind}</span> behind. Nothing is lost; the document takes a little longer.",
            { span: (c) => <span className="font-num">{c}</span>, behind: clock(meeting.behind) },
          )}
        </p>
      )}
      <div>
        <PillSwitches />
      </div>
    </section>
  );
}

/** What goes into the recording. Nobody should find out after an hour that the others are missing. */
function Heard({ computer }: { computer: Meeting["computer"] }) {
  if (computer.is === "trouble") {
    return (
      <Callout tone="warning" size="sm" body="ink" role="status">
        {say(
          "Only your microphone is recorded, so the others in an online call are missing. {why}",
          { why: computer.why },
        )}
      </Callout>
    );
  }
  return (
    <p role="status" className="text-xs text-ink3">
      {computer.is === "off" ? say("PM records your microphone.") : ""}
      {computer.is === "heard"
        ? onMac()
          ? say("PM records your microphone and what this computer plays.")
          : say(
              "PM records your microphone and what plays on the loudspeakers or headphones this computer uses. A call on other ones is missing.",
            )
        : ""}
      {computer.is === "quiet" && (
        <>
          {say("PM records your microphone. This computer hasn’t played anything yet. {x}", {
            x: onMac() ? ALLOW_ON_MAC : SAME_OUTPUT,
          })}
        </>
      )}
    </p>
  );
}

/** There PM hears what goes to any output. */
const onMac = () => /mac/i.test(navigator.platform);

/** A Mac that was told no gives PM silence, and doesn't say so. */
const ALLOW_ON_MAC = say(
  "If you can hear the others, allow PM in System Settings, under Privacy & Security, Screen & System Audio Recording.",
);

/** On Windows and Linux PM hears the one output the system uses, and a call can use another. */
const SAME_OUTPUT = say(
  "PM hears only what plays on the loudspeakers or headphones this computer uses. If you can hear the others, the call uses different ones: choose the same in the call and in your sound settings.",
);

const DOING = {
  writing: say("Writing down the rest…"),
  voices: say("Telling the voices apart…"),
  summing: say("Writing the summary…"),
  saving: say("Making the document…"),
} as const;

function Writing({ meeting, run }: { meeting: Meeting; run: Run }) {
  const stage = meeting.stage as keyof typeof DOING;
  const done = meeting.seconds > 0 ? 1 - meeting.behind / meeting.seconds : null;
  return (
    <section className="flex flex-col gap-4" aria-label={say("The recording")}>
      <div className="flex items-center gap-4">
        <h2 className="min-w-0 flex-1 font-head text-lg text-ink [overflow-wrap:anywhere]">
          {meeting.title}
        </h2>
        {stage !== "saving" && <Delete run={run} />}
      </div>
      <p role="status" className="text-sm text-ink2">
        {say("{stage} You can go on with something else.", { stage: DOING[stage] })}
      </p>
      <Progress
        label={DOING[stage]}
        value={stage === "writing" || stage === "voices" ? done : null}
        valueText={say("{clock} of {seconds}", {
          clock: clock(meeting.seconds - meeting.behind),
          seconds: clock(meeting.seconds),
        })}
      />
      {meeting.why && (
        <Callout tone="warning" size="sm" body="ink">
          {meeting.why}
        </Callout>
      )}
      {stage === "writing" && <Words meeting={meeting} />}
    </section>
  );
}

function Stuck({ meeting, busy, run }: { meeting: Meeting; busy: boolean; run: Run }) {
  return (
    <section
      className="flex flex-col gap-4"
      aria-label={say("The recording")}
      data-help="meetings-after"
    >
      <h2 className="font-head text-lg text-ink [overflow-wrap:anywhere]">{meeting.title}</h2>
      <Callout tone="warning" size="md" body="ink" role="status">
        {sayWith("{x} The sound is still here, <span>{seconds}</span> of it.", {
          x: meeting.why ?? say("This meeting isn't written down yet."),
          span: (c) => <span className="font-num">{c}</span>,
          seconds: clock(meeting.seconds),
        })}
      </Callout>
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy} onClick={() => run(writeMeeting, toldAnyway)}>
          {say("Write it down")}
        </Button>
        <Delete run={run} />
      </div>
    </section>
  );
}

function Done({ meeting, busy, run }: { meeting: Meeting; busy: boolean; run: Run }) {
  const { openReaderById } = useReader();
  const { document } = meeting;
  const saveSound = async () => {
    const path = await saveFileDialog({
      title: say("Save the sound of this meeting"),
      defaultPath: `${fileName(meeting.title)}.wav`,
      filters: [{ name: say("Sound"), extensions: ["wav"] }],
    });
    if (path) run(() => saveMeetingSound(path));
  };
  return (
    <section
      className="flex flex-col gap-3 border-b border-border pb-5"
      aria-label={say("The last meeting")}
      data-help="meetings-after"
    >
      {document !== null && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="min-w-0 flex-1 text-sm text-ink [overflow-wrap:anywhere]">
            {say("“{title}” is a document now.", { title: meeting.title })}
          </p>
          <Button variant="secondary" onClick={() => openReaderById(document)}>
            {say("Open it")}
          </Button>
        </div>
      )}
      {meeting.why && (
        <Callout tone="warning" size="sm" body="ink" role="status">
          {meeting.why}
        </Callout>
      )}
      {meeting.sound && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-ink2">
            {sayWith(
              "You kept its sound, <span>{seconds}</span>. Save it as a file, which isn’t encrypted, or delete it.",
              {
                span: (c) => <span className="font-num">{c}</span>,
                seconds: clock(meeting.seconds),
              },
            )}
          </p>
          <Button variant="secondary" disabled={busy} onClick={() => void saveSound()}>
            {say("Save the sound…")}
          </Button>
          <Button variant="tertiary" disabled={busy} onClick={() => run(deleteMeetingSound)}>
            {say("Delete it")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** What every system takes as a file's name. */
function fileName(title: string): string {
  return title.replace(/[<>:"/\\|?*]/g, "-").replace(/[. ]+$/, "") || say("Meeting");
}

/** Delete the whole recording, after a question. */
function Delete({ run }: { run: Run }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="tertiary" onClick={() => setAsking(true)}>
        {say("Delete")}
      </Button>
      <ConfirmDialog
        open={asking}
        title={say("Delete this recording?")}
        confirmLabel={say("Delete it")}
        danger
        initialFocus="cancel"
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          run(deleteMeeting);
        }}
      >
        {say("The sound and the words go for good, and there will be no document.")}
      </ConfirmDialog>
    </>
  );
}

function Words({ meeting, empty }: { meeting: Meeting; empty?: ReactNode }) {
  if (meeting.words.length === 0 && meeting.saying.length === 0) {
    return empty ? <p className="text-sm text-ink3">{empty}</p> : null;
  }
  return (
    <div className="flex select-text flex-col gap-2 text-sm text-ink [overflow-wrap:anywhere]">
      <MeetingLines meeting={meeting} />
    </div>
  );
}

const BARS = 24;

/** How loud it is, so that a silent microphone is seen at once. */
function Meter({ level }: { level: number }) {
  // Speech at a normal distance is far below the loudest there is.
  const lit = Math.round(Math.min(1, level * 3) * BARS);
  return (
    <span aria-hidden className="flex h-4 items-center gap-[3px]">
      {Array.from({ length: BARS }, (_, i) => (
        <span
          key={i}
          className={`h-full w-[3px] rounded-full ${i < lit ? "bg-accent" : "bg-surface"}`}
        />
      ))}
    </span>
  );
}
