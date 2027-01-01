// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What shows under the Focus box while the person talks with the assistant: whether PM listens, thinks or
// speaks, what it heard, and the ways to stop. It is there for exactly as long as the talk is, so the
// microphone is never open without it: when the box leaves the page, so does the talk.

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
  type RefObject,
} from "react";

import { Loudness } from "../../kit/dictation/Loudness";
import { appLanguage, say, sayAs } from "../../kit/lib/words";
import { voiceSettings } from "../../lib/dictation/controller";
import { answers, stop } from "../../lib/focusTalk";
import {
  dropDictation,
  endSpeaking,
  hushSpeaking,
  speakSentence,
  startSpeaking,
  startTalkTurn,
  stopDictation,
  voiceStatus,
} from "../../lib/ipc";
import { START, Talk, type Talking } from "../../lib/talk/controller";
import type { Engine } from "../../lib/talk/engine";
import type { VoiceStatus } from "../../lib/types";
import { Button, Callout, VisuallyHidden } from "../ui";

const language = () => appLanguage().slice(0, 2);

const engine: Engine = {
  listen: (on, begins) => startTalkTurn(language(), begins, on),
  done: stopDictation,
  drop: dropDictation,
  voice: (on) => startSpeaking(language(), on),
  speak: speakSentence,
  endSpeaking,
  hush: hushSpeaking,
};

/** What the person should know before the first answer: it may have no voice. */
function lacking(status: VoiceStatus | null): string | null {
  if (!status || status.aloud.by !== "here") return null;
  const has = status.voices.some((v) => v.whole && v.languages.includes(language()));
  return has
    ? null
    : say(
        "PM has no voice on this computer yet, so you read its answers. You can download one in Settings, under Voice.",
      );
}

export interface TalkBarHandle {
  /** Answer a typed line aloud. False when the talk is paused: then it is only typed. */
  take(line: string): boolean;
  /** Escape: be quiet, or end the talk when PM only listens. */
  escape(): void;
}

const nobody = () => () => {};
const notYet = () => START;

const listening = (company: string | null) =>
  company ? say("Listening, through {company}", { company }) : say("Listening");

/** What PM is doing. Speech that leaves this computer is said for as long as it does. */
function doing({ phase, company }: Talking): string {
  switch (phase) {
    case "opening":
      return say("Opening the microphone…");
    case "listening":
      return listening(company);
    case "thinking":
      return say("Thinking…");
    case "speaking":
      return company ? say("Speaking, through {company}", { company }) : say("Speaking");
    case "paused":
      return say("Paused");
  }
}

export function TalkBar({
  ref,
  box,
  send,
  onEnd,
  compact,
}: {
  ref: Ref<TalkBarHandle>;
  /** The Focus box. */
  box: RefObject<HTMLElement | null>;
  /** Place a line in it. Resolves once all there is to come of it has come. */
  send: (line: string) => Promise<void>;
  onEnd: () => void;
  compact: boolean;
}) {
  const [talk, setTalk] = useState<Talk | null>(null);
  const latest = useRef({ send, onEnd });
  useEffect(() => {
    latest.current = { send, onEnd };
  });

  useEffect(() => {
    let gone = false;
    let mine: Talk | null = null;
    const begin = (status: VoiceStatus | null) => {
      if (gone) return;
      mine = new Talk(
        engine,
        {
          root: () => box.current,
          send: (line) => latest.current.send(line),
          stop,
          answers,
        },
        {
          headphones: status?.aloud.headphones ?? false,
          onBye: () => latest.current.onEnd(),
        },
      );
      setTalk(mine);
      mine.start(lacking(status));
    };
    // Without an answer the microphone says what is wrong.
    voiceStatus().then(begin, () => begin(null));
    const onHidden = () => {
      if (document.hidden && mine && mine.now().phase !== "paused") {
        mine.pause(say("PM stopped listening while its window was hidden."));
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onHidden);
      mine?.end();
    };
  }, [box]);

  const now = useSyncExternalStore(talk?.subscribe ?? nobody, talk?.now ?? notYet);
  const { phase, level, heard, why, trouble, others } = now;
  const answering = phase === "thinking" || phase === "speaking";
  useImperativeHandle(
    ref,
    () => ({
      take: (line) => talk?.take(line) ?? false,
      escape: () => {
        if (answering) talk?.quiet();
        else onEnd();
      },
    }),
    [talk, answering, onEnd],
  );

  const mainButton = useRef<HTMLButtonElement>(null);
  const answerOthers = (how: (() => void) | undefined) => {
    if (talk) how?.call(talk);
    // The buttons go, and the keyboard stays in the bar.
    mainButton.current?.focus();
  };
  const settings = (trouble ?? why) && voiceSettings();
  return (
    <div
      role="group"
      data-help="focus-talk"
      aria-label={say("The talk with the assistant")}
      className="pm-paper mt-2 flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-border2 bg-panel px-3 py-2 text-sm text-ink2"
    >
      {/* Only this: a screen reader that said "Listening" would be the first thing PM hears. */}
      <VisuallyHidden role="status">
        {phase === "paused" ? `${doing(now)}. ${why ?? ""}` : ""}
      </VisuallyHidden>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {phase === "listening" && <Loudness level={level} />}
          {answering && <Waves speaking={phase === "speaking"} />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{doing(now)}</span>
          {/* With headphones the microphone is open all the while. */}
          {answering && now.hears && (
            <span className="ml-2 flex min-w-0 items-center gap-2">
              <Loudness level={level} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{listening(now.hearsBy)}</span>
            </span>
          )}
        </span>
        <span className="flex shrink-0 gap-2">
          {/* In a loud room PM may not notice a pause. */}
          {phase === "listening" && now.spoke && (
            <Button
              size="sm"
              onClick={() => {
                talk?.done();
                // This one goes, and the keyboard stays in the bar.
                mainButton.current?.focus();
              }}
            >
              {sayAs("talk", "Done")}
            </Button>
          )}
          {phase === "paused" ? (
            <Button ref={mainButton} variant="primary" size="sm" onClick={() => talk?.goOn()}>
              {say("Go on")}
            </Button>
          ) : (
            <Button
              ref={mainButton}
              size="sm"
              onClick={() => (answering ? talk?.quiet() : talk?.pause())}
            >
              {answering ? say("Stop") : say("Pause")}
            </Button>
          )}
          <Button variant="tertiary" size="sm" onClick={onEnd}>
            {say("End talk")}
          </Button>
        </span>
      </div>
      {(phase === "listening" || phase === "thinking") && (
        <p
          className={`text-ink3 [overflow-wrap:anywhere] ${compact ? "line-clamp-2" : "line-clamp-4"}`}
        >
          {heard || say("Ask something, or say what changed. “Goodbye” ends the talk.")}
        </p>
      )}
      {others.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {/* All of it can be seen: all of it goes to the assistant with one press. */}
          <p
            className={`min-w-0 flex-1 basis-48 overflow-y-auto whitespace-pre-line text-xs text-ink3 [overflow-wrap:anywhere] ${compact ? "max-h-8" : "max-h-16"}`}
          >
            {say("Left out, because it didn’t sound like you: {text}", { text: others.join("\n") })}
          </p>
          <span className="flex shrink-0 gap-2">
            <Button size="xs" onClick={() => answerOthers(talk?.thatWasMe)}>
              {say("That was me")}
            </Button>
            <Button size="xs" variant="tertiary" onClick={() => answerOthers(talk?.leaveOut)}>
              {say("Dismiss")}
            </Button>
          </span>
        </div>
      )}
      {why && <p className="text-ink3 [overflow-wrap:anywhere]">{why}</p>}
      {trouble && <Callout tone="warning">{trouble}</Callout>}
      {settings && (
        <span>
          <Button
            size="xs"
            onClick={() => {
              onEnd();
              settings();
            }}
          >
            {say("Voice settings")}
          </Button>
        </span>
      )}
    </div>
  );
}

/** PM's own voice, or its thinking. It stands still for who wants less movement; the words beside it say the
 *  same. */
function Waves({ speaking }: { speaking: boolean }) {
  return (
    <span aria-hidden="true" className="flex h-3.5 items-center gap-0.5 text-accent-text">
      {[6, 12, 9, 13, 7].map((height, i) => (
        <span
          key={i}
          className="w-[3px] animate-pulse rounded-full bg-current motion-reduce:animate-none"
          style={{ height: speaking ? height : 4, animationDelay: `${i * 140}ms` }}
        />
      ))}
    </span>
  );
}
