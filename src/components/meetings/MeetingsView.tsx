// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Meetings tab (#1271), there while the Meetings mod runs. On the left a recording and the meetings there
// are; on the right the notes of the one that was chosen, or the words as they come. The recording is Rust's
// and goes on when this page is left; the sign for it is in the title bar (RecordingSign), which also follows
// it for this page.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import {
  readChoicesOpen,
  readMeetingChoices,
  untilClosed,
  writeChoicesOpen,
  writeMeetingChoices,
  type MeetingChoices,
} from "../../lib/meetingPrefs";
import { DocumentPane } from "../../lib/reader";
import { useRecordedMeetings } from "../../lib/recordedMeetings";
import { useWide } from "../../lib/useWide";
import type { Meeting, VoiceStatus } from "../../lib/types";
import {
  Button,
  Callout,
  Collapsible,
  ConfirmDialog,
  Explain,
  Field,
  Input,
  Progress,
  SettingRow,
  Toggle,
} from "../ui";
import { cn } from "../ui/cn";
import { MeetingLines } from "./MeetingLines";
import { MeetingList } from "./MeetingList";
import { PillSwitches } from "./PillSwitches";
import { SpeakerSwitch } from "./SpeakerSwitch";
import { say, sayCommas, sayWith } from "../../kit/lib/words";

/** Words that are this many seconds behind are worth saying. */
const LATE = 30;
/** From this width on, in rem, the list and the notes stand beside each other. */
const BOTH = 42;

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

  const { list, error: unread, load } = useRecordedMeetings(meeting);
  const [shown, setShown] = useState(untilClosed.shown);
  const show = useCallback((document: number | null) => {
    untilClosed.shown = document;
    setShown(document);
  }, []);
  const close = useCallback(() => show(null), [show]);
  const open = list?.find((m) => m.document.id === shown)?.document ?? null;

  const stage = meeting?.stage ?? null;
  const made = meeting?.document ?? null;
  const before = useRef(stage);
  useEffect(() => {
    const was = before.current;
    before.current = stage;
    // A new recording: its words are what there is to see now.
    if (stage === "recording" && was !== null && was !== stage) show(null);
    if (stage !== null && stage !== "done") untilClosed.awaited = stage !== "none";
    // The notes are there, perhaps since somebody was on another tab. Whoever reads others goes on with those.
    if (stage !== "done" || !untilClosed.awaited || list === null) return;
    untilClosed.awaited = false;
    if (made !== null && !open) show(made);
  }, [stage, made, open, list, show]);

  const live = stage === "recording" || stage === "writing" ? meeting : null;
  const beside = open !== null || live !== null;
  const [page, both] = useWide<HTMLDivElement>(BOTH);
  return (
    <div ref={page} className="flex min-h-0 flex-1 flex-col">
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
      {/* In a narrow window one of the two is there at a time, but for a recording's words. */}
      <div className={cn("flex min-h-0 flex-1", !both && "flex-col")}>
        <div
          className={cn(
            "pm-people-pane min-h-0 flex-col overflow-y-auto border-border",
            both
              ? "flex w-[22rem] flex-none border-r"
              : open
                ? "hidden"
                : live
                  ? "flex flex-[1.5] border-b"
                  : "flex flex-1",
          )}
        >
          <div className="flex flex-col gap-5 border-b border-border p-4">
            {error && (
              <Callout tone="danger" size="sm" role="alert">
                {error}
              </Callout>
            )}
            {stage === "recording" && <Recording meeting={meeting!} busy={busy} run={run} />}
            {meeting && meeting.stage in DOING && <Writing meeting={meeting} run={run} />}
            {stage === "stuck" && <Stuck meeting={meeting!} busy={busy} run={run} />}
            {stage === "done" && <Done meeting={meeting!} busy={busy} run={run} />}
            {live && open && (
              <Button variant="secondary" size="sm" className="self-start" onClick={close}>
                {say("Back to this recording")}
              </Button>
            )}
            {(stage === "none" || (stage === "done" && !meeting!.sound)) && (
              <Begin
                busy={busy}
                run={run}
                backgroundModel={backgroundModel}
                onOpenVoice={onOpenVoice}
                // Nothing else is on the page yet, and somebody new should see what there is to choose.
                unfolded={list !== null && list.length === 0}
              />
            )}
          </div>
          {unread && (
            <Callout size="sm" role="alert" className="m-4">
              {unread}
            </Callout>
          )}
          {list && list.length > 0 && (
            <MeetingList meetings={list} shown={shown} onShow={show} onDeleted={load} />
          )}
        </div>
        <section
          aria-label={say("Notes")}
          className={cn(
            "pm-people-pane min-h-0 min-w-0 flex-1 flex-col",
            both || beside ? "flex" : "hidden",
          )}
        >
          {open ? (
            <DocumentPane key={open.id} doc={open} onClose={close} />
          ) : live ? (
            <Words meeting={live} />
          ) : (
            <p className="p-6 text-sm text-ink3">
              {stage !== null && stage in DOING
                ? say("The notes of this meeting appear here once they are ready.")
                : list && list.length > 0
                  ? say("Choose a meeting to read its notes.")
                  : say("Record a meeting, and its notes appear here.")}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

/** Does it, and shows what comes of it unless `show` says otherwise. */
type Run = (what: () => Promise<Meeting>, show?: (meeting: Meeting) => void) => void;

/** What it answers may be older than what PM has told since: the words can be there by then. */
const toldAnyway = () => {};

function Begin({
  busy,
  run,
  backgroundModel,
  onOpenVoice,
  unfolded,
}: { busy: boolean; run: Run; unfolded: boolean } & Props) {
  const [name, setName] = useState(untilClosed.name);
  const [choices, setChoices] = useState(readMeetingChoices);
  const choose = (choice: Partial<MeetingChoices>) => {
    const now = { ...choices, ...choice };
    setChoices(now);
    writeMeetingChoices(now);
  };
  const { computer, headphones, speakers, summary, keepSound } = choices;
  const [fold, setFold] = useState(readChoicesOpen);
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

  /** What is on, for as long as the switches are folded away. */
  const inWords = () => {
    const on = [
      computer ? say("both sides of a call") : say("your microphone"),
      computer && headphones && say("with headphones"),
      // In one room that takes the model.
      speakers && (computer || voice?.speakers.whole === true) && say("who spoke"),
      summary && backgroundModel !== null && say("a summary"),
      keepSound && say("the sound is kept"),
    ];
    return sayCommas(on.filter((word) => word !== false));
  };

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
          keepSound,
          summary: summary && backgroundModel !== null,
          speakers,
          computer,
          headphones: computer && headphones,
        };
        run(async () => {
          const meeting = await startMeeting(as);
          untilClosed.name = "";
          return meeting;
        });
      }}
    >
      {missing && (
        <Callout
          tone="info"
          size="md"
          body="ink"
          className="flex flex-wrap items-center justify-between gap-3"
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
            onChange={(e) => {
              untilClosed.name = e.target.value;
              setName(e.target.value);
            }}
          />
        )}
      </Field>
      <Callout size="md" live={false}>
        {say("Tell everyone first that you are recording. In many places they have to agree.")}
      </Callout>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy || missing}>
          {busy ? say("Opening the microphone…") : say("Record")}
        </Button>
        {voice && !missing && (
          <span className="min-w-0 flex-1 basis-32 text-xs text-ink3">
            {company
              ? say("The sound goes to {company}, which writes it down.", { company })
              : say("It is written down on this computer.")}
          </span>
        )}
      </div>
      <Collapsible
        title={say("What to record and write")}
        open={fold ?? unfolded}
        onOpenChange={(open) => {
          setFold(open);
          writeChoicesOpen(open);
        }}
      >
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
          {(a11y) => (
            <Toggle {...a11y} checked={computer} onChange={(on) => choose({ computer: on })} />
          )}
        </SettingRow>
        {computer && (
          <SettingRow
            label={say("I wear headphones")}
            description={say(
              "Your microphone then stays at full volume. Without headphones it hears the others too, so PM turns it down while they speak.",
            )}
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={headphones}
                onChange={(on) => choose({ headphones: on })}
              />
            )}
          </SettingRow>
        )}
        <SpeakerSwitch
          on={speakers}
          onChange={(on) => choose({ speakers: on })}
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
              onChange={(on) => choose({ summary: on })}
            />
          )}
        </SettingRow>
        <SettingRow
          label={say("Keep the sound")}
          description={say("Otherwise PM deletes it once the document is there.")}
        >
          {(a11y) => (
            <Toggle {...a11y} checked={keepSound} onChange={(on) => choose({ keepSound: on })} />
          )}
        </SettingRow>
        <PillSwitches />
      </Collapsible>
      {!(fold ?? unfolded) && <p className="-mt-3 pl-5 text-xs text-ink3">{inWords()}</p>}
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
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-num text-3xl text-ink">{clock(meeting.seconds)}</span>
        <Meter level={meeting.level} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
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
  const saveSound = async () => {
    const path = await saveFileDialog({
      title: say("Save the sound of this meeting"),
      defaultPath: `${fileName(meeting.title)}.wav`,
      filters: [{ name: say("Sound"), extensions: ["wav"] }],
    });
    if (path) run(() => saveMeetingSound(path));
  };
  // Its notes are in the list.
  if (!meeting.why && !meeting.sound) return null;
  return (
    <section
      className="flex flex-col gap-3"
      aria-label={say("The last meeting")}
      data-help="meetings-after"
    >
      <h2 className="font-head text-lg text-ink [overflow-wrap:anywhere]">{meeting.title}</h2>
      {meeting.why && (
        <Callout tone="warning" size="sm" body="ink" role="status">
          {meeting.why}
        </Callout>
      )}
      {meeting.sound && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-ink2">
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

/** The words as they come. The newest stays in view, but not while somebody reads further up. */
function Words({ meeting }: { meeting: Meeting }) {
  const { words, saying, stage } = meeting;
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [words, saying]);
  const none = words.length === 0 && saying.length === 0;
  return (
    <div
      ref={box}
      // A scroller the keyboard can reach.
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="flex min-h-0 flex-1 select-text flex-col gap-2 overflow-y-auto p-6 text-sm text-ink [overflow-wrap:anywhere]"
    >
      {!none ? (
        <MeetingLines meeting={meeting} />
      ) : (
        stage === "recording" && (
          <p className="text-ink3">{say("The words appear here as they are said.")}</p>
        )
      )}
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
