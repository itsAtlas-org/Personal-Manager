// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus box: one line, typed in plain words. It is on the Focus tab and under the briefing in the
// always-on-top window (PopoverRoot), which is why it stands on its own: that window doesn't load the
// app, so this file may only bring along what the window has already (PM's own commands and the shared
// controls). It opens nothing itself. Where a question or a project goes is its host's to say.

import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  addPreference,
  askAboutPm,
  changeFromFocus,
  devModeState,
  noteAsked,
  pickFocusChange,
  resolveFlag,
  routeFocusInput,
  setWebSearchAuto,
  wordsToLookUp,
} from "../lib/ipc";
import { useTalkOn } from "../lib/dictation/on";
import { answers as talked, ask, startLookup, useFocusTalk, withOurDates } from "../lib/focusTalk";
import { useFocusReplies, type FocusReplies } from "../lib/focusPrefs";
import type { AskedStep, AssistantProposed, FocusOrdered, FocusRoute } from "../lib/types";
import { formatDateOnly } from "../lib/format";
import { announceWebSearchChanged } from "../lib/webSearch";
import { useTheme } from "../theme";
import { AssistantAsk } from "./assistant/AssistantAsk";
import { ConfirmRow } from "./ConfirmRow";
import { FocusAnswer } from "./FocusAnswer";
import { TalkButton } from "./talk/TalkButton";
import type { TalkBarHandle } from "./talk/TalkBar";
import type { AskedOfCalendar } from "./FocusEvent";
import type { CalendarAsk } from "../lib/calendarAsk";
import { Button, Input, Textarea } from "./ui";
import { say, sayCount, sayWith } from "../kit/lib/words";

/** A line that fits several things, to pick from. */
type Which = {
  kind: "which";
  text: string;
  options: Extract<FocusOrdered, { result: "which" }>["options"];
};
/** Changes that wait for a yes, or were made and can be undone here. */
type Changes = { kind: "changes"; proposed: AssistantProposed };
/** What a line asks of the calendar, shown before the Calendar tab does it. */
type OfCalendar = { kind: "calendar"; asked: AskedOfCalendar; said: string };

/** Loaded when a line is about the calendar: the small briefing window does without it. */
const FocusEvent = lazy(() => import("./FocusEvent").then((m) => ({ default: m.FocusEvent })));
/** Loaded at the first talk. */
const TalkBar = lazy(() => import("./talk/TalkBar").then((m) => ({ default: m.TalkBar })));

interface Draft {
  text: string;
  /** What PM asks before it goes on. "words": what the assistant would search for, to be read first. */
  pending:
    | FocusRoute
    | { kind: "words"; text: string; words: string }
    | Which
    | Changes
    | OfCalendar
    | null;
  note: string | null;
  /** PM is placing the line, or doing what was confirmed. */
  busy: boolean;
}

const EMPTY: Draft = { text: "", pending: null, note: null, busy: false };

// The line and what is staged for it (a pending confirm / a note) must outlive a tab switch, and so must
// what PM makes of a line it is still reading: the whole Focus view unmounts, so component-local state would
// be dropped. Remembered until the window reloads. Each window has its own: two half-typed lines are two
// lines.
let draft = EMPTY;
/** The line that was sent last, for the assistant's log: by the time of a press the box may hold another. */
let sent = "";
const tell = (what: AskedStep, said?: string) => noteAsked(sent, what, said);
/** The line that was sent goes out of the box. One typed since stays, as it does during a talk. */
const without = () => (draft.text.trim() === sent ? "" : draft.text);
const readers = new Set<() => void>();

function set(next: Partial<Draft>) {
  draft = { ...draft, ...next };
  readers.forEach((r) => r());
}

const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

/** Have the assistant answer under the box. The line comes back where there is no answer. */
async function answer(line: string, aloud: boolean, send?: Parameters<typeof ask>[2]) {
  set({ ...EMPTY, text: without() });
  const back = (note: string) => set({ note, text: draft.text || line });
  try {
    if (!(await ask(line, aloud, send))) back(say("Stopped."));
  } catch (e) {
    back(String(e));
  }
}

/** The polymorphic focus box (board card 9, decisions 6–7). One typed line is classified by a
 *  background router and placed: mark a visible flag done (a deliberate user assertion — confirmed here
 *  before it commits, so nothing is ever crossed off without a vouch), capture a durable preference,
 *  ask a question, or edit a project. No pre-scoping click — natural language picks the target from the
 *  visible flag set.
 *
 *  A question goes to a fresh chat. With the assistant on (#1446) one about the user's own things is
 *  answered under the box, and where PM can't tell, or the question is about the world, it asks: nothing
 *  goes to a chat, which can search the web, before a press or the person's yes to searches PM decides on.
 *  The chat looks it up while the box is free again, and its answer comes back under it. What the assistant
 *  writes for a search is always read first.
 *
 *  With the assistant on, a line that asks for a change gets it shown under the box, with Yes, Edit and No,
 *  and Undo after. Where it fits several things the person picks one.
 *
 *  A line about PM itself (#1478) is answered under the box too, from what the page knows of PM.
 *
 *  With the Voice mod and the assistant on, the box has an icon for a live talk. What is said then goes the way of a
 *  typed line, and what comes of it is read out (lib/talk/controller.ts).
 *
 *  `onAsk` and `onOpenProject` may say how it went: the box waits for a promise, keeps the line when it
 *  is refused and shows why. */
export function FocusBox({
  onAsk,
  onOpenProject,
  onResolved,
  onCalendar,
  onMail,
  assistant = false,
  className = "",
  compact = false,
  replies,
  fill = false,
}: {
  onAsk: (text: string) => void | Promise<void>;
  onOpenProject: (project: string) => void | Promise<void>;
  onResolved: () => void;
  /** Take a line about the calendar to the Calendar tab. Absent where there is none (I-22). */
  onCalendar?: (ask: CalendarAsk) => void;
  /** Take a line that asks for a mail to the Mail tab. Absent where there is none (I-22). */
  onMail?: (text: string) => void;
  /** The assistant is on, and the line in the empty box says what it can do. */
  assistant?: boolean;
  className?: string;
  /** For a narrow window: a shorter hint, and a question's buttons under it, not beside it. */
  compact?: boolean;
  /** How answers show, where it isn't as chosen for Focus. */
  replies?: FocusReplies;
  /** The host has nothing else in it: the answers take all the room it has. */
  fill?: boolean;
}) {
  const { text, pending, note, busy } = useSyncExternalStore(subscribe, () => draft);
  const talk = useFocusTalk();
  const answering = talk.running !== null;
  const asOnFocus = useFocusReplies();
  const texting = (replies ?? asOnFocus) === "texting";
  const { depth } = useTheme();
  const canTalk = useTalkOn();
  const [talking, setTalking] = useState(false);
  // Over for good: it must not begin again by itself once the assistant or the mod is back on.
  if (talking && !canTalk) setTalking(false);
  const box = useRef<HTMLDivElement>(null);
  const talkBar = useRef<TalkBarHandle>(null);

  /** Do something with the line, and say what went wrong where it did. */
  async function run(work: () => Promise<void>) {
    set({ busy: true });
    try {
      await work();
    } catch (e) {
      set({ note: String(e) });
      tell("failed", String(e));
    } finally {
      set({ busy: false });
    }
  }

  // How often something was sent off: each makes its mark on Go once more.
  const [sends, setSends] = useState(0);
  async function submit() {
    const line = text.trim();
    if (!line || busy || answering) return;
    setSends((n) => n + 1);
    // During a talk a typed line is answered aloud too.
    if (!talkBar.current?.take(line)) await place(line);
  }

  /** One that was said. Resolves once all there is to come of it has come. */
  async function placeSaid(line: string) {
    // The other window may have asked something too.
    while (draft.busy || talked.now().running !== null) {
      await new Promise((go) => setTimeout(go, 100));
    }
    if (!without()) set({ text: line });
    await place(line, true);
  }
  const said = useRef(placeSaid);
  useEffect(() => {
    said.current = placeSaid;
  });

  /** Find out what the line is, and do what it takes. `aloud`: the answer is read to them. */
  async function place(line: string, aloud = false) {
    set({ note: null, pending: null });
    sent = line;
    let mine: (() => Promise<void>) | null = null;
    await run(async () => {
      const route = await routeFocusInput(line);
      switch (route.kind) {
        case "resolve":
        case "prefer":
        case "choose":
          set({ pending: route }); // stage it — the strip below goes on with it
          break;
        case "look_up":
          await startLookup(route.text, null, false);
          set({ text: without() });
          break;
        case "both": {
          const words = await wordsToLookUp(route.text);
          if (words) set({ pending: { kind: "words", text: route.text, words } });
          else mine = () => answer(route.text, aloud);
          break;
        }
        case "answer":
          mine = () => answer(route.text, aloud);
          break;
        case "about_pm":
          mine = () =>
            answer(route.text, aloud, async () => {
              // Every help text of the app, which the small briefing window otherwise does without.
              const { pmGuide } = await import("../lib/pmGuide");
              const devMode = await devModeState().then(
                (s) => s.on,
                () => false,
              );
              return askAboutPm(route.text, pmGuide(depth, devMode), route.idea);
            });
          break;
        case "ask":
          await onAsk(route.text); // a fresh, flag-grounded chat
          tell("handed", "chat");
          set({ text: without() });
          break;
        case "edit":
          if (route.project) {
            await onOpenProject(route.project); // the project's view
            tell("handed", "project");
            set({ text: without() });
          } else {
            set({ note: say("Open the project to edit its milestones.") });
          }
          break;
        case "change":
          show(route.text, await changeFromFocus(route.text, route.flag));
          break;
        case "mail":
          if (onMail) {
            set({ text: without() });
            tell("handed", "mail");
            onMail(route.text);
          } else
            set({
              note: say("PM's own window can write mail, this small one can't. Ask it there."),
            });
          break;
        case "unclear":
          set({
            note: say("Not sure what to do with that — try rephrasing, or ask it as a question."),
          });
          break;
      }
    });
    await (mine as (() => Promise<void>) | null)?.();
  }

  /** What came of a line that asks for a change. The line stays where nothing did. */
  function show(line: string, ordered: FocusOrdered) {
    switch (ordered.result) {
      case "proposed": {
        const { proposed } = ordered;
        const left = proposed.dropped;
        set({
          text: without(),
          pending: { kind: "changes", proposed },
          note:
            left > 0
              ? sayCount(
                  left,
                  "PM left out one change: not possible, or like that already.",
                  "PM left out {n} changes: not possible, or like that already.",
                )
              : null,
        });
        break;
      }
      case "which":
        set({ pending: { kind: "which", text: line, options: ordered.options } });
        break;
      case "new_event":
      case "move_event":
        if (onCalendar) set({ pending: { kind: "calendar", asked: ordered, said: line } });
        else
          set({
            note: say(
              "PM's own window can change your calendar, this small one can't. Ask it there.",
            ),
          });
        break;
      case "nothing":
        set({ pending: null, note: ordered.why });
        break;
    }
  }

  /** The person doesn't want what PM asks about. */
  const refuse = () => {
    tell("no");
    set({ pending: null });
  };

  const confirmPending = () =>
    run(async () => {
      tell("yes");
      if (pending?.kind === "resolve") {
        await resolveFlag(pending.flag_id);
        set({ note: say("Marked done: {label}", { label: pending.label }) });
        onResolved(); // regenerate the briefing so the resolved flag drops out of it
      } else if (pending?.kind === "prefer") {
        const { scope, entity_id, condition, value, ends_on } = pending.draft;
        await addPreference(scope, entity_id, condition, value, ends_on);
        set({ note: say("Saved — PM will keep that in mind.") });
      }
      set({ pending: null, text: without() });
    });

  const askInChat = (line: string) =>
    run(async () => {
      await onAsk(line);
      tell("handed", "chat");
      set({ pending: null, text: without() });
    });

  /** Send a chat to the web. `always`: and from now on without asking, in chats too. */
  const search = (line: string, words: string | null, always = false) =>
    run(async () => {
      if (always) {
        await setWebSearchAuto(true);
        announceWebSearchChanged();
      }
      tell("handed", words === null ? "web" : `web: ${words}`);
      await startLookup(line, words, true);
      set({ pending: null, text: without() });
    });

  // In a talk PM reads it out itself. A screen reader would say it into the microphone.
  const live = talking ? "off" : undefined;
  // In the small window what PM asks takes the room of what it said before.
  const asks = ["choose", "words", "which", "changes", "calendar"].includes(pending?.kind ?? "");
  const answers = !(compact && asks) && (
    <FocusAnswer talk={talk} compact={compact} texting={texting} fill={fill} spoken={talking} />
  );
  return (
    <div
      ref={box}
      onKeyDown={(e) => {
        if (!talking || e.key !== "Escape") return;
        e.stopPropagation();
        talkBar.current?.escape();
      }}
      // A talk waits for it before it reads out what came of a line (lib/talk/screen.ts).
      aria-busy={busy || undefined}
      className={`pm-box ${fill ? `flex h-full min-h-0 flex-col ${texting ? "justify-end" : ""}` : ""} ${className}`}
      data-help="focus-box"
    >
      {texting && answers}
      <div className="pm-box-field flex items-center gap-2">
        <Input
          value={text}
          onChange={(e) =>
            set({
              text: e.target.value,
              // Where to look was asked about the line as it was.
              ...((pending?.kind === "choose" ||
                pending?.kind === "words" ||
                pending?.kind === "which") && { pending: null }),
            })
          }
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          // Not `disabled`, which would take the keyboard out of the box between a question and the next.
          readOnly={busy}
          aria-label={say("Tell PM what changed, or ask")}
          placeholder={hint(assistant, compact)}
          data-help="focus-box-input"
        />
        <Button
          variant="secondary"
          className="pm-go"
          onClick={() => void submit()}
          disabled={busy || answering || !text.trim()}
        >
          {sends > 0 && <span key={sends} aria-hidden className="pm-go-mark" />}
          {busy ? "…" : say("Go")}
        </Button>
        {canTalk && <TalkButton on={talking} onPress={() => setTalking(!talking)} />}
      </div>

      {canTalk && talking && (
        <Suspense fallback={null}>
          <TalkBar
            ref={talkBar}
            box={box}
            send={(line) => said.current(line)}
            onEnd={() => setTalking(false)}
            compact={compact}
          />
        </Suspense>
      )}

      {pending?.kind === "resolve" && (
        <ConfirmRow
          prompt={
            <>
              {sayWith("Mark <span>{label}</span> as done?", {
                span: (c) => <span className="font-medium text-ink2">{c}</span>,
                label: pending.label,
              })}
            </>
          }
          yes={{ label: say("Mark done") }}
          onYes={() => void confirmPending()}
          onNo={refuse}
          busy={busy}
          compact={compact}
        />
      )}
      {pending?.kind === "prefer" && (
        <ConfirmRow
          prompt={
            <>
              {pending.draft.project_name
                ? pending.draft.condition
                  ? pending.draft.ends_on
                    ? sayWith(
                        "Remember: <span>“{value}”</span> · for {projectName} · when {condition} · until {endsOn}",
                        {
                          span: (c) => <span className="font-medium text-ink2">{c}</span>,
                          value: pending.draft.value,
                          projectName: pending.draft.project_name,
                          condition: pending.draft.condition,
                          endsOn: formatDateOnly(pending.draft.ends_on),
                        },
                      )
                    : sayWith(
                        "Remember: <span>“{value}”</span> · for {projectName} · when {condition}",
                        {
                          span: (c) => <span className="font-medium text-ink2">{c}</span>,
                          value: pending.draft.value,
                          projectName: pending.draft.project_name,
                          condition: pending.draft.condition,
                        },
                      )
                  : pending.draft.ends_on
                    ? sayWith(
                        "Remember: <span>“{value}”</span> · for {projectName} · until {endsOn}",
                        {
                          span: (c) => <span className="font-medium text-ink2">{c}</span>,
                          value: pending.draft.value,
                          projectName: pending.draft.project_name,
                          endsOn: formatDateOnly(pending.draft.ends_on),
                        },
                      )
                    : sayWith("Remember: <span>“{value}”</span> · for {projectName}", {
                        span: (c) => <span className="font-medium text-ink2">{c}</span>,
                        value: pending.draft.value,
                        projectName: pending.draft.project_name,
                      })
                : pending.draft.condition
                  ? pending.draft.ends_on
                    ? sayWith(
                        "Remember: <span>“{value}”</span> · when {condition} · until {endsOn}",
                        {
                          span: (c) => <span className="font-medium text-ink2">{c}</span>,
                          value: pending.draft.value,
                          condition: pending.draft.condition,
                          endsOn: formatDateOnly(pending.draft.ends_on),
                        },
                      )
                    : sayWith("Remember: <span>“{value}”</span> · when {condition}", {
                        span: (c) => <span className="font-medium text-ink2">{c}</span>,
                        value: pending.draft.value,
                        condition: pending.draft.condition,
                      })
                  : pending.draft.ends_on
                    ? sayWith("Remember: <span>“{value}”</span> · until {endsOn}", {
                        span: (c) => <span className="font-medium text-ink2">{c}</span>,
                        value: pending.draft.value,
                        endsOn: formatDateOnly(pending.draft.ends_on),
                      })
                    : sayWith("Remember: <span>“{value}”</span>", {
                        span: (c) => <span className="font-medium text-ink2">{c}</span>,
                        value: pending.draft.value,
                      })}
            </>
          }
          yes={{ label: say("Save") }}
          onYes={() => void confirmPending()}
          onNo={refuse}
          busy={busy}
          compact={compact}
        />
      )}
      {pending?.kind === "which" && (
        <div
          className="mt-2 text-sm text-ink3"
          role="group"
          aria-label={say("Which one do you mean?")}
        >
          <p role="status" aria-live={live} data-aloud="">
            {say("Which one do you mean?")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {pending.options.map((option, at) => (
              <Button
                key={at}
                size="sm"
                disabled={busy}
                data-say="pick"
                className="max-w-full text-left [overflow-wrap:anywhere] whitespace-normal"
                onClick={() =>
                  void run(async () =>
                    show(pending.text, await pickFocusChange(pending.text, option.draft)),
                  )
                }
              >
                {withOurDates(option.label)}
              </Button>
            ))}
            <Button variant="tertiary" size="sm" disabled={busy} data-say="no" onClick={refuse}>
              {say("None of these")}
            </Button>
          </div>
        </div>
      )}
      {pending?.kind === "changes" && (
        <AssistantAsk
          key={pending.proposed.entries[0].batch}
          proposed={pending.proposed}
          onNow={(proposed) => set({ pending: { kind: "changes", proposed } })}
          onDone={() => set({ pending: null, note: null })}
          spoken={talking}
        />
      )}
      {pending?.kind === "calendar" && (
        <Suspense fallback={<span data-busy="" hidden />}>
          <FocusEvent
            asked={pending.asked}
            said={pending.said}
            onGo={(ask) => {
              // With an event picked from several, that one.
              const which = ask.kind === "add" ? ask.title : ask.event.summary;
              tell("yes", `"${which}" ${"at" in ask ? JSON.stringify(ask.at) : ""}`.trim());
              set({ ...EMPTY, text: without() });
              onCalendar?.(ask);
            }}
            onNo={refuse}
            compact={compact}
            spoken={talking}
          />
        </Suspense>
      )}
      {pending?.kind === "choose" && pending.web !== "no" && (
        <SearchFirst
          prompt={
            pending.web === "goes_on"
              ? say(
                  "Go on searching the web? The search is made from this line and the ones before it, and nothing else.",
                )
              : pending.world
                ? say("Search the web for exactly this line?")
                : say("Where should PM look? The web gets exactly this line.")
          }
          onSearch={(always) => void search(pending.text, null, always)}
          onPm={() => void answer(pending.text, talking)}
          busy={busy}
          answering={answering}
          compact={compact}
        />
      )}
      {pending?.kind === "words" && (
        <div className="mt-2 text-sm text-ink3">
          <label data-aloud="">
            {say("PM would search the web for exactly this. Change it if you like.")}
            <Textarea
              value={pending.words}
              rows={2}
              onChange={(e) => set({ pending: { ...pending, words: e.target.value } })}
              className="mt-1"
              readOnly={busy}
            />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={busy || !pending.words.trim()}
              data-say="yes"
              data-ask={`${say("Search")}?`}
              onClick={() => void search(pending.text, pending.words)}
            >
              {say("Search")}
            </Button>
            <Button
              size="sm"
              disabled={busy || answering}
              onClick={() => void answer(pending.text, talking)}
            >
              {say("Answer from PM")}
            </Button>
            <Button variant="tertiary" size="sm" disabled={busy} data-say="no" onClick={refuse}>
              {say("Cancel")}
            </Button>
          </div>
        </div>
      )}
      {pending?.kind === "choose" && pending.web === "no" && (
        <ConfirmRow
          prompt={
            pending.world
              ? say(
                  "This looks like one for the web. A chat gets exactly this line. With a Brave key in Settings, Search, PM can look it up here.",
                )
              : say("Where should PM look? A chat gets exactly this line.")
          }
          yes={{ label: say("Ask in Chat") }}
          no={{ label: say("Answer from PM"), equal: true }}
          onYes={() => void askInChat(pending.text)}
          onNo={() => void answer(pending.text, talking)}
          busy={busy || answering}
          compact={compact}
        />
      )}
      {note && (
        <p
          role="status"
          aria-live={live}
          data-aloud=""
          className="mt-2 text-sm text-ink2 [overflow-wrap:anywhere]"
        >
          {note}
        </p>
      )}
      {!texting && answers}
    </div>
  );
}

/** What the empty box says. The small window sends events and mail to PM's own, so it names neither. */
function hint(assistant: boolean, compact: boolean): string {
  if (assistant)
    return compact
      ? say("Ask, or add a task…")
      : say("Ask, add a task, move a meeting, write a mail…");
  return compact ? say("Mark done, or ask…") : say("Ask a question, or say what is done…");
}

/** Before a line goes to the web: yes or no, and whether to be asked again. */
function SearchFirst({
  prompt,
  onSearch,
  onPm,
  busy,
  answering,
  compact,
}: {
  prompt: string;
  onSearch: (always: boolean) => void;
  onPm: () => void;
  busy: boolean;
  /** The assistant is on another line. A search doesn't wait for it. */
  answering: boolean;
  compact: boolean;
}) {
  const [always, setAlways] = useState(false);
  return (
    <>
      <ConfirmRow
        prompt={prompt}
        yes={{ label: say("Search the web") }}
        no={{ label: say("Answer from PM"), equal: true, disabled: answering }}
        onYes={() => onSearch(always)}
        onNo={onPm}
        busy={busy}
        compact={compact}
      />
      <label className="mt-1 flex min-h-6 cursor-pointer items-center gap-2 text-xs text-ink3">
        <input
          type="checkbox"
          className="shrink-0 accent-[var(--accent)]"
          checked={always}
          disabled={busy}
          onChange={(e) => setAlways(e.target.checked)}
        />
        {say("From now on, let PM search without asking, in chats too.")}
      </label>
    </>
  );
}
