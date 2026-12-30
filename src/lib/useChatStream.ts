// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { answerChatAccess, sendMessage, setChatAccessRule } from "./ipc";
import { useDevMode } from "./capabilities";
import { readShowThinking } from "./chatPrefs";
import { LOCAL_AI_SWITCH_EVENT } from "./localAiSwitch";
import { useErrorUnderStrip } from "./vaultChange";
import type {
  ChatArea,
  ChatFallback,
  ChatThought,
  EntryRef,
  GroundingConfidence,
  LiveThought,
  LocalAiSwitch,
  LookedIn,
  Message,
  NotWorkingInfo,
  PromptMessage,
  ServedBy,
  ThoughtFold,
  WebChoice,
} from "./types";

/** The "not working" card and what it needs to re-send the turn it belongs to: the conversation and
 *  the text of the failed message (the backend discards the unanswered turn itself on the next send,
 *  so re-sending the same text never duplicates it). */
export interface NotWorkingState {
  convId: number;
  text: string;
  /** What the Web button said for this message, so a re-send asks the same of the web. Rust keeps what
   *  the first search found for some minutes, so that one message isn't paid for twice. */
  web: WebChoice;
  info: NotWorkingInfo;
}

/** `all` less the entry of one chat; the same object when it has none. */
function without<T>(all: Record<number, T>, convId: number): Record<number, T> {
  if (!(convId in all)) return all;
  const others = { ...all };
  delete others[convId];
  return others;
}

/** PM asking what this chat may see before it answers (#1442). */
export interface AccessAsk {
  areas: ChatArea[];
  /** The project whose chat this is, which is all it would see. */
  project: string | null;
}

/** The message that waits for the answer, to be sent again. */
export interface WaitingMessage {
  text: string;
  web: WebChoice;
}

/** What the person says to it. With `everyChat` it holds for every chat, and PM doesn't ask again; what
 *  they left out of a yes is still refused in this chat alone. */
export interface AccessAnswer {
  grant: ChatArea[];
  refuse: ChatArea[];
  everyChat: boolean;
}

/** What a send can carry besides its text. */
export interface SendOptions {
  /** A click on the "not working" card: this turn goes to exactly this model. */
  routeOverride?: EntryRef | null;
  /** What that card said was already tried for this turn. */
  tried?: EntryRef[] | null;
  /** The composer's Web button, for this message only. */
  web?: WebChoice;
}

/**
 * Chat send + streaming state, shared by the global chat (App) and the
 * per-project scoped chat (ProjectView). A reply streams over a Tauri `Channel`
 * that can't be cancelled from the frontend and can outlive the view the user is
 * looking at, so every write is gated on whether `convId` is still the displayed
 * conversation: a reply for a chat the user has since left is dropped instead of
 * bleeding into the one now on screen (and leaving its composer stuck disabled).
 * Both chats share this one implementation so the guard can't drift between two
 * hand-rolled copies.
 *
 * `currentConvId` is a live getter for the conversation the caller is currently
 * showing (e.g. `() => activeIdRef.current`).
 */
export function useChatStream(currentConvId: () => number | null) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownError = useErrorUnderStrip(error);
  // Developer mode only: the exact assembled request PM sent for a turn, keyed by the assistant
  // message id (from the `done` event). Ephemeral — captured live this session, never persisted — but
  // kept across conversation/tab switches: keyed by id, it only ever renders under its own turn (never a
  // reloaded-from-history one that was never captured), so it survives leaving and re-opening the chat.
  const [prompts, setPrompts] = useState<Record<number, PromptMessage[]>>({});
  // Sibling of `prompts` (card #402): the per-turn grounding-confidence readout, keyed the same way and
  // with the same lifecycle (kept across switches so a captured readout doesn't vanish on a tab switch),
  // for calibrating the gate.
  const [confidences, setConfidences] = useState<Record<number, GroundingConfidence>>({});
  // Which provider actually answered each turn ("local"/"cloud"), keyed by assistant message id (from
  // the `done` event) — the source for ChatView's per-message "via <model> - local/cloud" footer. Same
  // lifecycle as `prompts`/`confidences`: captured live, never persisted, kept across switches (it only
  // renders under its own turn, so a reloaded-from-history turn simply has no entry and shows model-only).
  // A turn the On battery policy moved is stored as "cloud-on-battery" (#432): it is a choice the
  // footer words, not a fallback, so it never sets the strip below.
  const [providers, setProviders] = useState<Record<number, ServedBy>>({});
  // Why the web wasn't searched for a turn that asked for it, or not for all of it: a line of the
  // backend's, keyed and kept like `providers`, for ChatView to show under that answer.
  const [webNotes, setWebNotes] = useState<Record<number, string>>({});
  // The parts of PM looked in for an answer (#1442), keyed and kept the same way.
  const [lookedIn, setLookedIn] = useState<Record<number, LookedIn>>({});
  // PM is asking what a chat may see, by its chat. The send waits for the answer and goes on with it, but
  // only while that chat is on screen: waiting any longer, it would hold up the next chat's messages. The
  // question itself stays, and its message is sent anew when it is answered later.
  const [asks, setAsks] = useState<Record<number, AccessAsk & WaitingMessage>>({});
  const waiting = useRef(new Map<number, (go: boolean) => void>());
  // Transient like `error`: set when a turn fell back from the preferred local endpoint to cloud (the
  // `fallback` event, which arrives after the tokens and before `done`). Rendered as the dismissible
  // FallbackStrip and cleared on dismiss / next send / conversation switch — NOT on `done`.
  const [fallback, setFallback] = useState<ChatFallback | null>(null);
  // Transient like `error`, and instead of it: set when a reply could not be answered and there is
  // something to offer (the `not_working` event). Cleared on the next send, a conversation switch or
  // when the person picks an offer.
  const [notWorking, setNotWorking] = useState<NotWorkingState | null>(null);
  // What had arrived of each reply that couldn't be saved, by its chat. The person waited for it and may
  // have paid for it, so it stays to be copied until PM takes their next message in that chat. It
  // outlives a switch to another chat, unlike the rest, and two chats can be answering at once.
  const [unsaved, setUnsaved] = useState<Record<number, string>>({});
  // Whether the latest send produced a card of its own (set during the send, read by `resend` once it
  // settles to decide whether the card a click replaced must come back).
  const lastSendCarded = useRef(false);
  // The chat Thinking toggle's output. `streamingThought` is the live thinking while a reply streams,
  // transient like `streaming`. `thoughts` has the same lifecycle as `prompts`: keyed by assistant
  // message id, committed on `done`, never persisted, kept across switches. Thinking is model output
  // and never saved, so a reloaded turn has none.
  const [streamingThought, setStreamingThought] = useState<LiveThought | null>(null);
  const [thoughts, setThoughts] = useState<Record<number, ChatThought>>({});
  // Where the user left the live thinking fold, per conversation: one reply streams per conversation
  // at a time, so the conversation names the turn until `done` gives it a message id. The live fold
  // and the settled one are separate mounts, with a gap between them while the messages reload, so
  // without this a fold opened to read mid-answer snapped shut and lost its place as the turn
  // settled. A ref, not state: nothing renders from it until a fold mounts and seeds from it (through
  // `streamingThought` and the committed thought). An entry is dropped when its conversation's next
  // send starts, and nothing reads it in between.
  const liveFolds = useRef(new Map<number, ThoughtFold>());

  // Keep the getter in a ref so `send` can stay stable across renders.
  const currentRef = useRef(currentConvId);
  currentRef.current = currentConvId;
  // Read the dev toggle through a ref for the same reason — `send` asks the backend to emit the prompt
  // only when Developer mode is on, without taking `devMode` as a dep and re-creating `send`.
  const { devMode } = useDevMode();
  const devModeRef = useRef(devMode);
  devModeRef.current = devMode;

  // A send refused because Local AI was off leaves a line that stops being true the moment it is
  // switched back on (#1214). Only that line goes: the unsent message stays queued with its "Try
  // again", and nothing is sent by itself. The words are Rust's (`list_plan::explain` and
  // `local_ai_switch::OFF_REFUSAL`, which both begin with them).
  useEffect(() => {
    const onSwitch = (e: Event) => {
      if (!(e as CustomEvent<LocalAiSwitch>).detail.on) return;
      setError((shown) => (shown?.startsWith("Local AI is off.") ? null : shown));
    };
    window.addEventListener(LOCAL_AI_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(LOCAL_AI_SWITCH_EVENT, onSwitch);
  }, []);

  /** Drop a finished/abandoned stream's transient UI. Call when the displayed
   *  conversation changes (switch, new chat, project change) so a previous
   *  send's streaming bubble and disabled composer don't linger. The dev-only
   *  `prompts`/`confidences` maps are deliberately NOT cleared here — they're keyed
   *  by assistant message id, so they only attach to their own turn, and keeping
   *  them lets a captured readout survive a tab switch or conversation revisit.
   *  `thoughts` is kept for the same reason; only the live `streamingThought` goes. */
  const clearTransient = useCallback(() => {
    for (const go of waiting.current.values()) go(false);
    waiting.current.clear();
    setStreaming(null);
    setStreamingThought(null);
    setSending(false);
    setError(null);
    setFallback(null);
    setNotWorking(null);
  }, []);

  /** Dismiss the fallback honesty strip (the user has seen it). Transient-only; a new send or a
   *  conversation switch also clears it. */
  const dismissFallback = useCallback(() => setFallback(null), []);

  /** The live thinking fold reporting where the user left it (ChatView's `onLiveFold`). Only the
   *  conversation on screen has a live fold, so that is the one it belongs to. */
  const noteLiveFold = useCallback((fold: ThoughtFold) => {
    const id = currentRef.current();
    if (id !== null) liveFolds.current.set(id, fold);
  }, []);

  /** Where the user left a SETTLED turn's thinking fold, keyed by its message id. Kept in a ref, not
   *  in `thoughts`, so a scroll in the fold re-renders nothing; the fold reads it when it next mounts
   *  (a tab or conversation switch), so a fold the user closed stays closed. */
  const settledFolds = useRef(new Map<number, ThoughtFold>());
  const noteThoughtFold = useCallback((id: number, fold: ThoughtFold) => {
    settledFolds.current.set(id, fold);
  }, []);
  const thoughtFold = useCallback((id: number) => settledFolds.current.get(id), []);

  /** Append the user's message optimistically and stream the assistant reply
   *  into `streaming`. Resolves once the exchange is persisted (whether or not
   *  the user is still viewing it) so the caller can reload persisted state.
   *
   *  Resolves **`true` only when the exchange actually completed** — the type-ahead queue (#152)
   *  must stop rather than send a second user turn after a failed one, which the backend's
   *  alternation guard would reject anyway. Tracked in a local, not from `error` state: an error
   *  arriving for a conversation the user has since left never reaches `setError`, but it is still
   *  a failure the queue has to respect. Never rejects. */
  const send = useCallback(
    async (
      convId: number,
      text: string,
      { routeOverride = null, tried = null, web = "off" }: SendOptions = {},
    ): Promise<boolean> => {
      const isCurrent = () => currentRef.current() === convId;
      let ok = true;
      // Set when the card was shown for this send: the rejection that follows carries the same
      // sentence, and the card must not be replaced by it.
      let carded = false;
      lastSendCarded.current = false;
      setError(null);
      setFallback(null);
      setNotWorking(null);
      // Whatever was asked about an earlier message goes with it: this one asks for itself.
      setAsks((all) => without(all, convId));
      // The last reply that couldn't be saved goes once PM has taken this message, which the first
      // event says: a message PM refuses (while a change of the vault waits for a restart, say) only
      // rejects. Until then it stays, or a refusal would take the reply with it for nothing.
      let taken = false;
      const takeUnsaved = () => {
        if (taken) return;
        taken = true;
        setUnsaved((all) => without(all, convId));
      };
      const optimistic: Message = {
        id: -Date.now(),
        conversation_id: convId,
        role: "user",
        content: text,
        model: null,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimistic]);
      setStreaming("");
      setStreamingThought(null);
      setSending(true);

      let acc = "";
      // Held from the `prompt` event (which fires before the first token) and committed to `prompts`
      // under the assistant message id once `done` delivers it, so the dropdown attaches to its turn.
      let captured: PromptMessage[] | null = null;
      let capturedConfidence: GroundingConfidence | null = null;
      // Likewise: it comes before the reply, and belongs under it.
      let webNote: string | null = null;
      const looked: { in: LookedIn | null } = { in: null };
      // Set by the event, read once the send that carried it is refused.
      const asking: { now: AccessAsk | null } = { now: null };
      // This turn's thinking, accumulated the same way as `acc` and committed to `thoughts` on `done`.
      // `skipped` is a `no_room` note: the turn was answered without thinking, and the UI says so.
      let live: LiveThought | null = null;
      let skipped = false;
      liveFolds.current.delete(convId);
      // Publish the live thought with where the user left its fold, so a fold that mounts again (the
      // user came back mid-reply) opens where they left it.
      const showThought = () => {
        if (live && isCurrent())
          setStreamingThought({ ...live, fold: liveFolds.current.get(convId) });
      };
      const once = () =>
        sendMessage(
          convId,
          text,
          (event) => {
            takeUnsaved();
            // Always accumulate so a resumed view shows the full reply; only write to
            // shared UI state while this is still the conversation on screen.
            if (event.type === "token") {
              acc += event.text;
              if (isCurrent()) setStreaming(acc);
              // The first answer token stops the thinking clock — once per turn. The thought is
              // published on every token, not only that one: a view the user left and came back to
              // mid-answer had it cleared, and would otherwise lose the fold until `done`.
              if (live && live.answeredAt === null) live = { ...live, answeredAt: Date.now() };
              showThought();
            } else if (event.type === "thinking") {
              live = live
                ? { ...live, text: live.text + event.text }
                : { text: event.text, startedAt: Date.now(), answeredAt: null };
              // `streaming` too: ChatView draws the live block inside the streaming column, and a view
              // the user left and came back to mid-thought had both cleared — without this it would
              // stay blank until the first answer token, which can be minutes away.
              if (isCurrent()) setStreaming(acc);
              showThought();
            } else if (event.type === "thinking_note") {
              if (event.note === "fell_back") {
                // The local model's thinking, under a reply the cloud is about to give: drop it.
                live = null;
                if (isCurrent()) setStreamingThought(null);
              } else if (event.note === "no_room") {
                skipped = true;
              }
            } else if (event.type === "prompt") {
              captured = event.messages;
              capturedConfidence = event.confidence;
            } else if (event.type === "web_note") {
              webNote = event.note;
            } else if (event.type === "looked_in") {
              looked.in = { parts: event.parts, mails: event.mails };
            } else if (event.type === "ask_access") {
              asking.now = { areas: event.areas, project: event.project };
            } else if (event.type === "done") {
              // Whatever chat is on screen: it is keyed by its message, so it can only show under that
              // answer, and nothing else will say that the web wasn't searched for it.
              const note = webNote;
              if (note) setWebNotes((prev) => ({ ...prev, [event.message_id]: note }));
              const found = looked.in;
              if (found) setLookedIn((prev) => ({ ...prev, [event.message_id]: found }));
              const p = captured;
              if (p && isCurrent()) setPrompts((prev) => ({ ...prev, [event.message_id]: p }));
              const c = capturedConfidence;
              if (c && isCurrent()) setConfidences((prev) => ({ ...prev, [event.message_id]: c }));
              const t: LiveThought | null = live;
              // Only a reply the local model gave carries a thought. A cloud reply never sits under
              // local thinking (`fell_back` already dropped any that was shown), nor under "Answered
              // without thinking": a `no_room` turn whose local leg then failed before answering was
              // answered by the cloud, which never thinks here, so neither that line's reason nor its
              // fix applies to it.
              if ((t || skipped) && event.served_by === "local" && isCurrent()) {
                const thought: ChatThought = {
                  text: t?.text ?? "",
                  seconds: t
                    ? Math.max(0, Math.floor(((t.answeredAt ?? Date.now()) - t.startedAt) / 1000))
                    : null,
                  skipped,
                  fold: liveFolds.current.get(convId),
                };
                setThoughts((prev) => ({ ...prev, [event.message_id]: thought }));
              }
              if (isCurrent()) {
                const servedBy: ServedBy = event.on_battery ? "cloud-on-battery" : event.served_by;
                setProviders((prev) => ({ ...prev, [event.message_id]: servedBy }));
              }
            } else if (event.type === "fallback") {
              if (isCurrent())
                setFallback({
                  kind: event.kind,
                  from_model: event.from_model,
                  to_model: event.to_model,
                  reason: event.reason,
                  steps: event.steps,
                  answered: event.answered,
                });
            } else if (event.type === "not_working") {
              ok = false;
              carded = true;
              lastSendCarded.current = true;
              // The card without the event's discriminant.
              const info: NotWorkingInfo = {
                turn_id: event.turn_id,
                class: event.class,
                headline: event.headline,
                reason: event.reason,
                detail: event.detail,
                reassurance: event.reassurance,
                offers: event.offers,
                can_edit_list: event.can_edit_list,
                limit: event.limit,
                tried: event.tried,
              };
              if (isCurrent()) setNotWorking({ convId, text, web, info });
            } else if (event.type === "error") {
              ok = false;
              if (isCurrent()) setError(event.message);
            }
          },
          devModeRef.current,
          // Read at send time, synchronously, so `send` needs no dep on it: a queued message goes with
          // the toggle as it stands the moment it is sent, not as it stood when it was typed.
          readShowThinking(),
          routeOverride,
          tried,
          web,
        );
      /** Whether to go on: the person answered, and didn't leave the chat first. */
      const answerTo = async (asked: AccessAsk) => {
        setAsks((all) => ({ ...all, [convId]: { ...asked, text, web } }));
        if (!isCurrent()) return false;
        setStreaming(null);
        const go = await new Promise<boolean>((resolve) => waiting.current.set(convId, resolve));
        if (go && isCurrent()) setStreaming("");
        return go;
      };
      try {
        for (;;) {
          asking.now = null;
          try {
            await once();
            break;
          } catch (e) {
            // PM asked instead of answering. Nothing was sent, so the same message goes again.
            if (asking.now === null) throw e;
            if (await answerTo(asking.now)) continue;
            ok = false;
            break;
          }
        }
      } catch (e) {
        ok = false;
        if (isCurrent() && !carded) setError(String(e));
      } finally {
        if (!ok && acc.trim()) setUnsaved((kept) => ({ ...kept, [convId]: acc }));
        if (isCurrent()) {
          setSending(false);
          setStreaming(null);
          setStreamingThought(null);
        }
      }
      return ok;
    },
    [],
  );

  /** Take a message off the screen that is about to be sent again: the backend discards its unanswered
   *  row itself, so the same text goes once. */
  const takeBack = useCallback((text: string) => {
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      return last && last.role === "user" && last.content.trim() === text.trim()
        ? prev.slice(0, -1)
        : prev;
    });
  }, []);

  /** Keep the person's answer to what PM asked in `convId`, and let the message go on. Gives the message
   *  back when nothing waits any more (they left the chat meanwhile), for the caller to send. Rejects,
   *  with the question still there, when PM couldn't keep the answer. */
  const answerAccess = async (
    convId: number,
    said: AccessAnswer,
  ): Promise<WaitingMessage | null> => {
    const { grant, refuse, everyChat } = said;
    if (grant.length) {
      await (everyChat
        ? setChatAccessRule(grant, "always")
        : answerChatAccess(convId, grant, true));
    }
    if (refuse.length) {
      // Left out of a yes, it is refused here; "never" is only for a plain no.
      await (everyChat && grant.length === 0
        ? setChatAccessRule(refuse, "never")
        : answerChatAccess(convId, refuse, false));
    }
    const ask = asks[convId];
    setAsks((all) => without(all, convId));
    const go = waiting.current.get(convId);
    waiting.current.delete(convId);
    if (go) go(true);
    if (go || !ask) return null;
    if (currentRef.current() === convId) takeBack(ask.text);
    return { text: ask.text, web: ask.web };
  };

  /** Re-send the turn the card belongs to, to one model the person picked (or, with no override, as
   *  an ordinary send, which is what "from now on" does once the setting has changed). The failed
   *  user message is taken off the screen first: the backend discards its unanswered row itself, so
   *  the same text goes once. Resolves like `send`. */
  const resend = useCallback(
    async (card: NotWorkingState, override: EntryRef | null): Promise<boolean> => {
      setNotWorking(null);
      takeBack(card.text);
      const ok = await send(card.convId, card.text, {
        routeOverride: override,
        tried: card.info.tried,
        web: card.web,
      });
      // A click the backend refused before sending anything (the entry gate, a vanished key, a
      // limit) leaves the plain error and no card of its own: put the previous card back beside the
      // error, so the person still has the other offers and "Edit my list".
      // The entry just clicked is not put back: it was refused or failed, and offering it again is
      // the loop the card must not make.
      if (!ok && !lastSendCarded.current && currentRef.current() === card.convId) {
        const same = (o: { provider: string; model: string }) =>
          override !== null && o.provider === override.provider && o.model === override.model;
        setNotWorking({
          ...card,
          info: {
            ...card.info,
            offers: card.info.offers.filter((o) => !same(o)),
            tried: override ? [...card.info.tried, override] : card.info.tried,
          },
        });
      }
      return ok;
    },
    [send, takeBack],
  );

  /** The unsaved reply of the chat on screen, if it has one. */
  const unsavedIn = (convId: number | null) => (convId === null ? null : (unsaved[convId] ?? null));

  /** What PM is asking in the chat on screen, if anything. */
  const askIn = (convId: number | null) => (convId === null ? null : (asks[convId] ?? null));

  return {
    messages,
    setMessages,
    askIn,
    answerAccess,
    lookedIn,
    unsavedIn,
    streaming,
    sending,
    error: shownError,
    setError,
    clearTransient,
    send,
    notWorking,
    resend,
    prompts,
    confidences,
    providers,
    webNotes,
    fallback,
    dismissFallback,
    streamingThought,
    thoughts,
    noteLiveFold,
    noteThoughtFold,
    thoughtFold,
  };
}
