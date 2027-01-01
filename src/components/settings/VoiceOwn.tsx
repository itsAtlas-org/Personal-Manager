// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Voice, "Only my voice": PM learns the user's voice from six sentences they read aloud, and then
// leaves out what somebody else says into a text box or to the assistant.

import { useEffect, useRef, useState } from "react";

import { Loudness } from "../../kit/dictation/Loudness";
import { say, sayAs, sayCount } from "../../kit/lib/words";
import {
  beginLearningVoice,
  dropDictation,
  endLearningVoice,
  forgetMyVoice,
  installOwnVoice,
  readSentence,
  removeOwnVoice,
  sentenceRead,
  setOnlyMyVoice,
  setVoiceLearning,
  stopDictation,
  stopVoice,
  voiceStatus,
} from "../../lib/ipc";
import type { DictationEvent, SentenceRead, VoiceStatus } from "../../lib/types";
import {
  Button,
  Callout,
  ConfirmDialog,
  SectionInfo,
  SectionLabel,
  SettingRow,
  Toggle,
} from "../ui";
import { WeightsRow } from "./VoiceParts";

/** Each takes about five seconds, and together they have most of the sounds of the language. Rust counts
 *  them too (`pm_voiceprint::SENTENCES`). */
const SENTENCES = [
  say("The old harbour wakes up slowly, with gulls above the boats and coffee on the quay."),
  say("My neighbour fixed the garden gate on Thursday, just before the heavy rain came down."),
  say("We could take the early train, share a table, and be there in good time for lunch."),
  say("Nobody noticed the small blue light until somebody asked about the strange noise."),
  say("She kept five jars of ginger, a box of matches and a very good torch in the cellar."),
  say("If the weather holds, I would rather walk home along the river than wait for the bus."),
];

export function VoiceOwn({
  status,
  run,
  trouble,
}: {
  status: VoiceStatus;
  run: (what: () => Promise<VoiceStatus>, then?: () => void) => void;
  trouble: string | null;
}) {
  const { ownVoice, knowsVoice, onlyMe, learns, learned, job } = status;
  const [reading, setReading] = useState(false);
  const [asking, setAsking] = useState<"forget" | "remove" | null>(null);
  /** What came of the sentences, or why there are none. */
  const [said, setSaid] = useState<string | null>(null);

  // Nothing of a lesson outlives it, also when the page is left in the middle.
  useEffect(() => {
    if (!reading) return;
    return () => void endLearningVoice().catch(() => {});
  }, [reading]);

  const end = (said: string | null) => {
    setReading(false);
    setSaid(said);
    run(voiceStatus);
  };
  const read = () => {
    setSaid(null);
    beginLearningVoice().then(
      () => setReading(true),
      (e) => setSaid(String(e)),
    );
  };

  return (
    <div
      id="sec-voice-own"
      data-settings-section
      className="pm-set-section pm-set-rows"
      data-help="settings-voice-own"
    >
      <SectionLabel>{say("Only my voice")}</SectionLabel>
      {trouble && (
        <Callout tone="danger" size="sm" role="alert">
          {trouble}
        </Callout>
      )}
      {(ownVoice.whole || knowsVoice || onlyMe) && (
        <SettingRow
          label={say("Leave out what others say")}
          description={
            !knowsVoice
              ? say("PM has to learn your voice for that: read six sentences aloud.")
              : ownVoice.whole || onlyMe
                ? say(
                    "In text boxes and in a talk with the assistant. You see what was left out, and can put it back.",
                  )
                : say("PM knows your voice. It needs the small model below to use that here.")
          }
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={onlyMe}
              disabled={!onlyMe && !(knowsVoice && ownVoice.whole)}
              onChange={(on) => run(() => setOnlyMyVoice(on))}
            />
          )}
        </SettingRow>
      )}
      {knowsVoice && (
        <SettingRow
          label={say("Keep learning my voice")}
          description={
            learned > 0
              ? sayCount(
                  learned,
                  "From what you dictate, when it is surely you. So far from {n} thing you said.",
                  "From what you dictate, when it is surely you. So far from {n} things you said.",
                )
              : say(
                  "From what you dictate, when it is surely you. So PM knows you better where it’s loud.",
                )
          }
        >
          {(a11y) => (
            <Toggle {...a11y} checked={learns} onChange={(on) => run(() => setVoiceLearning(on))} />
          )}
        </SettingRow>
      )}
      {onlyMe && !ownVoice.whole && (
        <Callout tone="warning" size="sm">
          {say(
            "The model that knows your voice isn’t here any more, so PM can’t listen to you. Download it again, or turn this off.",
          )}
        </Callout>
      )}
      {onlyMe && ownVoice.whole && !knowsVoice && (
        <Callout tone="warning" size="sm">
          {say(
            "What PM has learned of your voice isn’t here any more, so PM can’t listen to you. Read the sentences again, or turn this off.",
          )}
        </Callout>
      )}
      <WeightsRow
        weights={ownVoice}
        ready={ownVoice.whole}
        job={job}
        what={say(
          "A small model that makes numbers of a voice, which are alike for the same person. It runs inside PM and sends nothing anywhere. It comes from Hugging Face, once, when you press Download.",
        )}
        about={say("Knows a voice, in any language.")}
        onDownload={() => run(installOwnVoice)}
        onStop={() => run(stopVoice)}
        onRemove={() => setAsking("remove")}
      />
      {reading ? (
        <Lesson onEnd={end} />
      ) : (
        (ownVoice.whole || knowsVoice) && (
          <div className="mt-2 flex flex-wrap items-center gap-2 px-2">
            {ownVoice.whole && (
              <Button variant="secondary" size="sm" disabled={job !== null} onClick={read}>
                {knowsVoice ? say("Read the sentences again") : say("Teach PM your voice")}
              </Button>
            )}
            {knowsVoice && (
              <Button
                variant="tertiary"
                size="sm"
                disabled={job !== null}
                onClick={() => setAsking("forget")}
              >
                {say("Forget my voice")}
              </Button>
            )}
            <span role="status" className="text-xs text-ink3">
              {said}
            </span>
          </div>
        )
      )}

      <SectionInfo
        title={say("How good is it, and what does PM keep?")}
        helpId="settings-voice-own"
      >
        <p>
          {say(
            "It is for a voice that isn’t yours: somebody in the room, a radio, or someone who picks up your computer. PM sorts out what clearly sounds like somebody else. When it isn’t sure it writes the words down, and about once in a hundred times it takes you for somebody else, more often where it is loud.",
          )}
        </p>
        <p>
          {say(
            "What you say goes into the box a passage at a time then, once PM has checked the voice on your computer. A company that turns your speech into words still hears everything the microphone hears.",
          )}
        </p>
        <p>
          {say(
            "It is no lock. A recording of you or a good imitation by a computer sounds like you, so your voice never opens PM and never allows anything.",
          )}
        </p>
        <p>
          {say(
            "Less than two seconds of speech say too little about a voice, so a word or two are always written down. In a talk with the assistant a spoken “yes” then changes nothing: you press the button.",
          )}
        </p>
        <p>
          {say(
            "PM keeps numbers that describe your voice, and no sound. They are encrypted on this computer, with a key in your computer’s keychain. They are in no backup and no export, and go to no company and no mod. Forgetting your voice deletes the key and the numbers.",
          )}
        </p>
        <p>
          {say(
            "A voice changes, so PM goes on learning if you let it: at most three things a day, and the newest thirty. They have to sound clearly like your six sentences, with nobody else in between, and never count more than the sentences do.",
          )}{" "}
          {say(
            "A phone that you linked gets to know your voice only if you turn that on for both, where you linked it.",
          )}
        </p>
        <p>
          {say(
            "With OpenRouter a whole recording comes back as one piece, so PM can’t take two voices in it apart. Meetings write down everybody.",
          )}
        </p>
      </SectionInfo>

      <ConfirmDialog
        open={asking !== null}
        title={
          asking === "remove" ? say("Remove {x}?", { x: ownVoice.name }) : say("Forget your voice?")
        }
        confirmLabel={asking === "remove" ? say("Remove") : say("Forget it")}
        danger
        onConfirm={() => {
          const what = asking === "remove" ? removeOwnVoice : forgetMyVoice;
          setAsking(null);
          setSaid(null);
          run(what);
        }}
        onClose={() => setAsking(null)}
      >
        {asking === "remove"
          ? [
              say("PM then writes down everybody again. You can download it again at any time."),
              knowsVoice &&
                say("What PM has learned of your voice stays until you press “Forget my voice”."),
            ]
              .filter(Boolean)
              .join(" ")
          : say(
              "PM deletes what it has learned of your voice and writes down everybody again. To go back you read the sentences once more.",
            )}
      </ConfirmDialog>
    </div>
  );
}

/** Where it stands with the sentence on the screen. */
type Now = "ready" | "opening" | "listening" | "working";

/** Louder than a room, from 0 to 1. Until then the system may be asking whether PM may use the microphone, and its
 *  question is in front of PM. */
const HEARD = 0.02;
/** This long behind another window, and PM listens no more. */
const AWAY_MS = 1000;

/** The six sentences, one after the other. The microphone opens with the first press, and goes on to the next
 *  sentence only with another one. For as long as it is open that is on the screen. */
function Lesson({ onEnd }: { onEnd: (said: string | null) => void }) {
  const [at, setAt] = useState(0);
  const [now, setNow] = useState<Now>("ready");
  const [level, setLevel] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  /** This sentence was read, and has to be once more. */
  const [again, setAgain] = useState(false);
  /** The number of the microphone that is open. */
  const id = useRef<number | null>(null);
  /** They pressed the button for the next sentence, or went to another window. */
  const ended = useRef<"pressed" | "away" | null>(null);
  const gone = useRef(false);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (id.current !== null) void dropDictation(id.current).catch(() => {});
    };
  }, []);

  const listen = () => {
    setNote(null);
    setLevel(0);
    setNow("opening");
    ended.current = null;
    let over = false;
    let heard = false;
    /** Since when PM hasn't been in front. */
    let away: number | null = null;
    const on = (event: DictationEvent) => {
      if (gone.current) return;
      if (event.kind === "open") setNow("listening");
      if (event.kind === "level") {
        setLevel(event.level);
        heard ||= event.level > HEARD;
        if (!heard || document.hasFocus()) away = null;
        else away ??= Date.now();
        if (away !== null && Date.now() - away >= AWAY_MS && ended.current === null) {
          ended.current = "away";
          if (id.current !== null) void dropDictation(id.current).catch(() => {});
        }
      }
      if (event.kind === "nothing") setNote(event.hint);
      if (event.kind === "over") {
        over = true;
        id.current = null;
        void went(event.why);
      }
    };
    readSentence(on).then(
      (begun) => {
        if (over) return;
        if (gone.current) void dropDictation(begun).catch(() => {});
        else id.current = begun;
      },
      // It took too long, or PM is doing something else by now.
      (e) => !gone.current && onEnd(String(e)),
    );
  };

  const went = async (why: string | null) => {
    let read: SentenceRead | null = null;
    try {
      read = await sentenceRead();
    } catch (e) {
      why = String(e);
    }
    if (gone.current) return;
    if (read === "learned") {
      return onEnd(say("PM knows your voice now, and leaves out what others say from here on."));
    }
    if (read === "mixed") {
      return onEnd(
        say(
          "These didn’t all sound like one person, so PM learned nothing. Begin again, please, where it is quiet.",
        ),
      );
    }
    setAgain(read !== "next");
    if (read === "next") {
      setAt((at) => at + 1);
      if (ended.current === "pressed") return listen();
    }
    if (ended.current === "away") {
      why = say("PM stopped listening, because another window was in front.");
    }
    // PM has locked since, and forgotten them all.
    if (read === null && why === null) return onEnd(say("PM stopped listening. Begin again."));
    setNote(
      read === "short"
        ? say("PM heard too little of that. Once more, please, a little louder or closer.")
        : why,
    );
    setNow("ready");
  };

  const last = at === SENTENCES.length - 1;
  const ready = now === "ready";
  return (
    <div
      role="group"
      aria-label={say("Teach PM your voice")}
      className="mt-2 flex flex-col gap-3 rounded-[var(--radius-sm)] border border-border2 bg-panel p-4"
    >
      <p className="text-xs text-ink3">
        {ready && at === 0 && !again
          ? say(
              "Read each sentence aloud, the way you usually speak. It should be quiet, and only you should be heard.",
            )
          : say("Sentence {n} of {all}", { n: at + 1, all: SENTENCES.length })}
      </p>
      <p aria-live="polite" className="max-w-prose text-lg leading-relaxed text-ink">
        {SENTENCES[at]}
      </p>
      {note && (
        <p role="alert" className="text-sm text-ink2">
          {note}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          size="sm"
          autoFocus
          // Not disabled, or the keyboard would lose it between two sentences.
          aria-disabled={!ready && now !== "listening"}
          onClick={() => {
            if (ready) listen();
            if (now !== "listening" || id.current === null) return;
            setNow("working");
            ended.current = "pressed";
            void stopDictation(id.current).catch(() => {});
          }}
        >
          {ready
            ? again
              ? say("Read it again")
              : say("Start reading")
            : last
              ? sayAs("voice", "Done")
              : say("Next sentence")}
        </Button>
        <Button variant="tertiary" size="sm" onClick={() => onEnd(null)}>
          {say("Cancel")}
        </Button>
        <span className="flex items-center gap-2 text-xs text-ink2">
          {now === "listening" && <Loudness level={level} />}
          {now === "opening" && say("Opening the microphone…")}
          {now === "listening" && say("Listening")}
          {now === "working" && say("One moment…")}
        </span>
      </div>
    </div>
  );
}
