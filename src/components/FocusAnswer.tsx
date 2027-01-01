// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What stands under the Focus box (#1446): the last question with the assistant's answer, and the ones
// before it folded behind one small button. Or, for who likes it better (Atlas, 29-12-2026), all of them above
// the box like messages: a choice in the Assistant page in Settings. The same exchanges either way. The words are a model's,
// written from everything PM holds, so only PM's own links work in them (`links="pm"`). What a chat looked up
// on the web says so, and the pages it cites stand under it by the addresses the search returned.

import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { continueFocusInChat } from "../lib/ipc";
import {
  clearAll,
  endLookup,
  lookUpAgain,
  putAway,
  soFar,
  stop,
  withOurDates,
  type TalkState,
} from "../lib/focusTalk";
import { formatDateTime, shortModel } from "../lib/format";
import { Markdown } from "../lib/markdown";
import { onTargetClick, openTarget, TARGET_PREFIX } from "../lib/targets";
import type { FocusExchange, FocusLookup } from "../lib/types";
import { ConfirmRow } from "./ConfirmRow";
import { FocusOffer } from "./FocusOffer";
import { Button, Callout, VisuallyHidden } from "./ui";
import { WebSource } from "./WebSource";
import { say } from "../kit/lib/words";

/** In the small window the box stays in reach, however long the words are. */
const SMALL = "max-h-[min(13rem,35vh)]";
/** All the room there is, where the box is the only thing in its window. */
const FILL = "min-h-0 flex-1";

type Asking = "chat" | "clear" | null;

/** `texting`: every exchange as messages, the newest at the bottom, for above the box. Otherwise one at a
 *  time, for under it. */
export function FocusAnswer({
  talk,
  compact,
  texting,
  fill = false,
  spoken = false,
}: {
  talk: TalkState;
  compact: boolean;
  texting: boolean;
  fill?: boolean;
  /** PM reads it to them, so a screen reader needn't. */
  spoken?: boolean;
}) {
  const { exchanges, running, lookups, words } = talk;
  const [earlier, setEarlier] = useState(false);
  const [asking, setAsking] = useState<Asking>(null);
  const [error, setError] = useState<string | null>(null);

  const newest = exchanges.length > 0 && exchanges[0].open ? exchanges[0] : null;
  // While a new one is being answered the last one is an earlier one.
  const shown = running === null ? newest : null;
  const folded = shown ? exchanges.slice(1) : exchanges;
  const written = running === null ? "" : soFar(words);

  async function run(work: () => Promise<unknown>) {
    setAsking(null);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(String(e));
    }
  }

  if (running === null && exchanges.length === 0 && lookups.length === 0) return null;
  const clear = (
    <Button variant="tertiary" size="sm" onClick={() => setAsking("clear")}>
      {say("Clear all")}
    </Button>
  );
  return (
    // One listener for every link in it, each a real link, so Enter works too.
    <div
      // A talk reads the answers as they are written, and asks nothing of what stands here.
      data-mute=""
      className={`pm-focus-answer text-sm text-ink2 ${texting ? "mb-2" : "mt-3"} ${fill ? "flex min-h-0 flex-col" : ""}`}
      onClick={onTargetClick}
    >
      {texting ? (
        <Messages talk={talk} written={written} compact={compact} fill={fill} spoken={spoken} />
      ) : (
        (running !== null || shown) && (
          <section
            aria-label={say("The assistant's answer")}
            aria-live={spoken ? "off" : "polite"}
            aria-busy={running !== null}
            // A scroller the keyboard can reach.
            tabIndex={compact ? 0 : undefined}
            className={compact ? `overflow-y-auto ${fill ? FILL : SMALL}` : undefined}
          >
            <p className="text-ink3 [overflow-wrap:anywhere]">{running ?? shown?.question}</p>
            {running !== null && !written ? (
              <Looking />
            ) : (
              <Answer of={running === null ? shown : null} compact={compact}>
                {running !== null ? written : (shown?.answer ?? "")}
              </Answer>
            )}
          </section>
        )
      )}

      <Lookups lookups={lookups} run={run} compact={compact} />

      {error && <Callout className="mt-2">{error}</Callout>}

      {asking === "chat" && shown && (
        <ConfirmRow
          prompt={say(
            "A new chat gets this question and answer. It uses your Chat model, and it can search the web.",
          )}
          yes={{ label: say("Open the chat") }}
          onYes={() =>
            void run(async () => {
              await openIts(shown);
            })
          }
          onNo={() => setAsking(null)}
          compact={compact}
        />
      )}
      {asking === "clear" && (
        <ConfirmRow
          prompt={say("Forget every question and answer here?")}
          yes={{ label: say("Clear") }}
          onYes={() => void run(clearAll)}
          onNo={() => setAsking(null)}
          compact={compact}
        />
      )}

      {asking === null && (
        <div className="pm-answer-row mt-1.5 flex flex-wrap items-center gap-1">
          {running !== null && (
            <Button size="sm" onClick={() => void run(stop)}>
              {say("Stop")}
            </Button>
          )}
          {shown && (
            <>
              {/* A chat knows nothing of PM itself, and sees no health figures. */}
              {!shown.about_pm && !shown.health && (
                <Button
                  size="sm"
                  // What was looked up has a chat already.
                  onClick={() => (shown.web ? void run(() => openIts(shown)) : setAsking("chat"))}
                >
                  {shown.web ? say("Open the chat") : say("Continue in Chat")}
                </Button>
              )}
              <Button
                variant="tertiary"
                size="sm"
                onClick={() => void run(putAway)}
                title={say("Your next question starts afresh, without this one.")}
              >
                {texting ? say("New topic") : say("Done")}
              </Button>
            </>
          )}
          {texting && running === null && clear}
          {!texting && folded.length > 0 && (
            <Button
              variant="tertiary"
              size="sm"
              aria-expanded={earlier}
              onClick={() => setEarlier(!earlier)}
            >
              {earlier ? say("Hide earlier") : say("Earlier ({n})", { n: folded.length })}
            </Button>
          )}
          {shown?.model && (
            <span className="ml-auto text-xs text-ink4 [overflow-wrap:anywhere]">
              {shown.local
                ? say("{model}, on your own server", { model: shortModel(shown.model) })
                : shortModel(shown.model)}
            </span>
          )}
        </div>
      )}

      {!texting && earlier && folded.length > 0 && (
        <div className="pm-slip mt-1.5 border-t border-rule pt-1.5">
          <ul
            aria-label={say("Earlier questions")}
            className={`overflow-y-auto ${compact ? SMALL : "max-h-72"}`}
          >
            {folded.map((e) => (
              <Earlier key={e.id} exchange={e} compact={compact} />
            ))}
          </ul>
          {clear}
        </div>
      )}
    </div>
  );
}

/** Open the chat that goes on from an answer, or that looked it up. */
async function openIts(exchange: FocusExchange) {
  const chat = await continueFocusInChat(exchange.id);
  openTarget(`${TARGET_PREFIX}chat/${chat}`);
}

/** What chats are looking up on the web, a line each. The box is free meanwhile. */
function Lookups({
  lookups,
  run,
  compact,
}: {
  lookups: FocusLookup[];
  run: (work: () => Promise<unknown>) => Promise<void>;
  compact: boolean;
}) {
  return (
    <div aria-live="polite">
      {lookups.length > 0 && (
        <ul
          aria-label={say("Being looked up on the web")}
          tabIndex={compact ? 0 : undefined}
          className={`pm-slip mt-2 border-t border-rule pt-0.5 ${
            compact ? "max-h-[min(6rem,20vh)] overflow-y-auto" : ""
          }`}
        >
          {lookups.map((l) => (
            <li key={l.id} className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                <p className="text-ink3">{l.question}</p>
                <p>{l.failed ?? say("Looking this up on the web…")}</p>
              </div>
              <span className="flex shrink-0 gap-1">
                {l.failed !== null && (
                  <Button size="sm" onClick={() => void run(() => lookUpAgain(l.id))}>
                    {say("Try again")}
                  </Button>
                )}
                <Button
                  variant={l.failed === null ? "secondary" : "tertiary"}
                  size="sm"
                  onClick={() => void run(() => endLookup(l.id))}
                >
                  {l.failed === null ? say("Stop") : say("Dismiss")}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** How long a silence is before the next message gets its time above it. */
const SILENCE_MS = 3_600_000;

/** The whole of it as messages: yours on the right, the assistant's on the left. */
function Messages({
  talk: { exchanges, running, words },
  written,
  compact,
  fill,
  spoken,
}: {
  talk: TalkState;
  written: string;
  compact: boolean;
  fill: boolean;
  spoken: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The newest stays in view, but not while somebody is reading further up.
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (running !== null && words === "") atEnd.current = true;
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [exchanges, running, words]);
  const inOrder = [...exchanges].reverse();
  return (
    <div
      ref={box}
      role="log"
      aria-label={say("Messages with the assistant")}
      aria-live={spoken ? "off" : undefined}
      aria-busy={running !== null}
      // A scroller the keyboard can reach.
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className={`pm-slip flex flex-col gap-2 overflow-y-auto ${fill ? FILL : compact ? SMALL : "max-h-96"}`}
    >
      {inOrder.map((e, i) => {
        const since =
          i === 0 ? Infinity : Date.parse(e.asked_at) - Date.parse(inOrder[i - 1].asked_at);
        return (
          <Fragment key={e.id}>
            {since > SILENCE_MS && (
              <p className="text-center text-xs text-ink4">{formatDateTime(e.asked_at)}</p>
            )}
            <Mine>{e.question}</Mine>
            {/* The messages scroll themselves, so a prompt among them stays small. */}
            <Answer of={e} compact>
              {e.answer}
            </Answer>
          </Fragment>
        );
      })}
      {running !== null && (
        <>
          <Mine>{running}</Mine>
          {written ? <Answer>{written}</Answer> : <Looking />}
        </>
      )}
    </div>
  );
}

function Mine({ children }: { children: string }) {
  return (
    <p className="ml-auto max-w-[85%] shrink-0 rounded-[var(--radius-sm)] bg-surface px-3 py-1.5 text-ink [overflow-wrap:anywhere]">
      <VisuallyHidden>{say("You:")} </VisuallyHidden>
      {children}
    </p>
  );
}

const Looking = () => <p className="mt-1 text-ink3">{say("Looking in PM…")}</p>;

function Answer({
  children,
  of = null,
  compact = false,
}: {
  children: string;
  /** The exchange whose answer this is, once it is kept. */
  of?: FocusExchange | null;
  compact?: boolean;
}) {
  return (
    <>
      <div className="pm-inline-md mt-1 shrink-0 [overflow-wrap:anywhere]">
        <Markdown links="pm">{withOurDates(children)}</Markdown>
      </div>
      {of?.web && <FromTheWeb exchange={of} both={of.web.both} words={of.web.words} />}
      {of?.about_pm && <FocusOffer offer={of.about_pm} compact={compact} />}
    </>
  );
}

/** Whose words an answer is made of, and the pages it cites. Their addresses are the search's own and never the
 *  answer's; PM keeps none, so an answer from before PM was last opened has only its chat. */
function FromTheWeb({
  exchange,
  both,
  words,
}: {
  exchange: FocusExchange;
  both: boolean;
  words: string | null;
}) {
  const pages = exchange.pages ?? [];
  const searched =
    exchange.searched ?? (words && say("PM searched the web for “{words}”.", { words }));
  return (
    <div className="mt-1 shrink-0 text-xs text-ink3 [overflow-wrap:anywhere]">
      <p>
        {both
          ? say("From the web and PM.{x}", { x: searched && ` ${searched}` })
          : say("From the web.{x}", { x: searched && ` ${searched}` })}
      </p>
      {pages.length > 0 && (
        <ul aria-label={say("Web pages it is from")}>
          {pages.map((page, i) => (
            <li key={i}>
              <WebSource source={page} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Earlier({ exchange, compact }: { exchange: FocusExchange; compact: boolean }) {
  return (
    <li>
      <details>
        <summary className="min-h-[var(--tap-min,24px)] cursor-pointer py-1 text-ink3 hover:text-ink [overflow-wrap:anywhere]">
          {exchange.question}
        </summary>
        <div className="pb-2 pl-4">
          <Answer of={exchange} compact={compact}>
            {exchange.answer}
          </Answer>
        </div>
      </details>
    </li>
  );
}
