// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  AnswerRating,
  ChatThought,
  Citation,
  GroundingConfidence,
  LiveThought,
  LookedIn,
  Message,
  PromptMessage,
  ServedBy,
  ThoughtFold,
} from "../lib/types";
import { MailLinks } from "./MailLinks";
import { scrollBehavior, useDepth } from "../theme";
import { useDevMode } from "../lib/capabilities";
import { useReader } from "../lib/reader";
import { Markdown } from "../lib/markdown";
import { citationTarget, linkCitations, readCitations } from "../lib/chatMarkdown";
import { saveAnswerAsNote } from "../lib/chatNote";
import { copyViaHost, openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { chatMessageMenuItems } from "../lib/chatMessageMenu";
import { normalizeTag, splitMentions } from "../lib/mentions";
import { listAccountMentions, listMilestoneMentions, listTags } from "../lib/ipc";
import { formatDate, shortModel } from "../lib/format";
import { inOllamaCloud, namesACloudModel, OLLAMA_CLOUD, useServedList } from "../lib/ollamaCloud";
import {
  answerFeedback,
  getSettings,
  rateAnswer,
  recordCitationClick,
  setRetrievalConfidenceThreshold,
} from "../lib/ipc";
import { Button, Collapsible, IconButton, VisuallyHidden } from "./ui";
import { useWaitingChanges, WaitingChanges } from "./assistant/WaitingChanges";
import { LiveThinkingBlock, ThinkingBlock } from "./ThinkingBlock";
import { OnlineSource, SOURCE_LINK, WebSource } from "./WebSource";
import { say, sayCommas, sayCount } from "../kit/lib/words";

interface Props {
  /** The conversation on screen, for what PM picked up in it and asks about (#1713). */
  conversationId?: number | null;
  messages: Message[];
  /** Live assistant text while a reply streams in; null when idle. */
  streaming: string | null;
  /** What had arrived of the last reply, when it couldn't be saved (`useChatStream`'s `unsaved`). */
  unsavedReply?: string | null;
  /** Live thinking while a reply streams (Thinking toggle). Never persisted. */
  streamingThought?: LiveThought | null;
  /** Each turn's thinking this session, keyed by assistant message id. */
  thoughts?: Record<number, ChatThought>;
  /** Where the user leaves the live thinking fold (`useChatStream`'s `noteLiveFold`), so the settled
   *  fold that replaces it opens as they left it. Absent: the settled fold always starts folded. */
  onLiveFold?: (fold: ThoughtFold) => void;
  /** Where the user leaves a settled turn's thinking fold, and where they left it last, keyed by
   *  message id (`useChatStream`'s `noteThoughtFold` / `thoughtFold`). Both stable. Absent: a settled
   *  fold remounts as its turn settled. */
  onThoughtFold?: (id: number, fold: ThoughtFold) => void;
  thoughtFold?: (id: number) => ThoughtFold | undefined;
  /** Developer mode only: the exact request PM sent for a turn, keyed by assistant message id, shown
   *  in a collapsed "prompt sent to the API" dropdown under that turn (card #395). Only turns sent this
   *  session carry one; reloaded history turns don't. */
  prompts?: Record<number, PromptMessage[]>;
  /** Developer mode only: the grounding-confidence readout for a turn (top rerank score / threshold /
   *  gated), keyed by assistant message id, shown under the answer for calibrating the gate (card #402). */
  confidences?: Record<number, GroundingConfidence>;
  /** Which provider answered each turn ("local"/"cloud", or "cloud-on-battery" for a turn the On
   *  battery policy moved), keyed by assistant message id (#297, #432). Live-session only (from the
   *  `done` event) — a reloaded-from-history turn has no entry and shows the model name alone (the
   *  provider is not persisted). */
  providers?: Record<number, ServedBy>;
  /** Why the web wasn't searched for an answer that asked for it (Web toggle), or not for all of the
   *  message, keyed by assistant message id: a sentence of PM's. Live-session only, like `providers`. */
  webNotes?: Record<number, string>;
  /** The parts of PM looked in for an answer (#1442), keyed by assistant message id. Live-session only. */
  lookedIn?: Record<number, LookedIn>;
  /** Show the per-message "via <model> · local/cloud" provenance footer. True only when a local
   *  endpoint is configured, so a cloud-only user sees no change (#297). */
  showProvenance?: boolean;
  /** Open a past chat a citation points to, at its cited turn (board card 7E PR3). Absent in surfaces
   *  where chat citations don't navigate. */
  onOpenChatCitation?: (conversationId: number, turnId: number | null) => void;
  /** A turn to scroll to and briefly flash — set when a chat citation clicked elsewhere navigated here
   *  to this exact turn. Carries a `nonce` that bumps on every click so clicking the *same* citation
   *  again re-fires the jump (a bare id wouldn't: React bails on a same-value state set). */
  focusTurn?: { id: number; nonce: number } | null;
}

/** A conversation reopened after this long reads as "resumed" — we mark it so the user knows they're
 *  continuing an older thread rather than mid-flow (board card 7E). 12h ≈ "not the same sitting". */
const RESUME_AFTER_MS = 12 * 60 * 60 * 1000;

/** The last-active date to show as a "resumed" marker, or null when the thread is fresh/current. Pure: the
 *  most recent message older than the resume threshold ⇒ this is a reopened conversation. Once the user
 *  sends again the newest message is current, so the marker naturally clears. */
function resumeMarkerDate(messages: Message[], now: number): string | null {
  const last = messages[messages.length - 1];
  if (!last) return null;
  const t = new Date(last.created_at).getTime();
  if (Number.isNaN(t) || now - t < RESUME_AFTER_MS) return null;
  return formatDate(last.created_at);
}

/** What a `@mention` can resolve to. Where a tag and a milestone share a name, the tag has it. */
interface KnownMentions {
  tags: readonly string[];
  milestones: readonly string[];
  accounts: readonly string[];
}

/**
 * A user's message with the `@mentions` that RESOLVED marked.
 *
 * Only real names are marked, and that is the whole point of showing it: it is how someone sees that
 * `@marketing` reached their Marketing files and that `@markting` did not — a pin that silently
 * matched nothing is otherwise indistinguishable from one that worked. A message with no resolved
 * mentions renders as one plain string, exactly as before.
 */
function MentionText({ text, known }: { text: string; known?: KnownMentions }) {
  // The tags go last: a later name wins the same spelling.
  const segments = useMemo(
    () =>
      splitMentions(text, [
        ...(known?.milestones ?? []),
        ...(known?.accounts ?? []),
        ...(known?.tags ?? []),
      ]),
    [text, known],
  );
  const tags = useMemo(() => new Set(known?.tags.map(normalizeTag)), [known]);
  const accounts = useMemo(() => new Set(known?.accounts.map(normalizeTag)), [known]);
  if (segments.length === 1 && !segments[0].tag) return <>{text}</>;
  return (
    <>
      {segments.map((seg, i) =>
        seg.tag ? (
          <span
            key={i}
            className="rounded-[var(--radius-sm)] bg-[color-mix(in_oklab,currentColor_18%,transparent)] px-1 font-medium"
            title={
              tags.has(normalizeTag(seg.tag))
                ? say("Pinned {tag} for this message — it also searched that tag's documents", {
                    tag: seg.tag,
                  })
                : accounts.has(normalizeTag(seg.tag))
                  ? say("Of your files, only those from {account} were searched", {
                      account: seg.tag,
                    })
                  : say('Gave PM the milestone "{tag}" with this message', { tag: seg.tag })
            }
          >
            {seg.text}
          </span>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

function Bubble({
  role,
  content,
  citationCount = 0,
  onCite,
  markdown = false,
  knownTags,
}: {
  role: string;
  content: string;
  citationCount?: number;
  onCite?: (n: number) => void;
  /** Render the body as Markdown through the sanitizing boundary. Set for the model's answers, not
   *  for the user's own message — what someone typed should never be reinterpreted. */
  markdown?: boolean;
  /** Tag names that exist, so a `@mention` that actually resolved can be marked (#276). Only the
   *  user's own turns are checked; the model does not pin tags. */
  knownTags?: KnownMentions;
}) {
  const isUser = role === "user";
  // A streaming reply sets `content` to the whole accumulated answer on EVERY token, and a Markdown
  // render of a ~2 KB answer measures ~8 ms — landing on each token that would be ~1 s of main-thread
  // work across one reply, on top of the parse growing as the answer does. Deferring lets React run
  // it at low priority and drop superseded intermediates, so the token feed and scrolling stay
  // smooth and the formatting still updates live. Settled turns are unaffected: their content never
  // changes, so the deferred value equals it immediately.
  const deferred = useDeferredValue(content);
  const text = markdown ? deferred : content;

  // One delegated listener instead of a handler per marker: the citation links are produced by the
  // Markdown renderer, so there is nothing to attach to individually. A real `<a href>` also fires
  // click on Enter, which keeps the citations keyboard-operable exactly as the old buttons were.
  const onCiteClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onCite) return;
    const href = (e.target as HTMLElement).closest?.("a[href]")?.getAttribute("href");
    const n = citationTarget(href, citationCount);
    if (n === null) return;
    e.preventDefault();
    onCite(n);
  };

  const body = !text ? (
    <span className="text-ink4">…</span>
  ) : markdown ? (
    <Markdown>{linkCitations(text, citationCount)}</Markdown>
  ) : (
    // Plain React nodes, NOT a trip through the Markdown boundary. The user's own text is
    // deliberately never reinterpreted as Markdown (see `markdown` above), and it does not need to
    // be: splitting a string into spans introduces no HTML, so the sanitizer's allowlist — which
    // permits neither `mark` nor a `class` on `span` — stays exactly as strict as it is.
    <MentionText text={text} known={knownTags} />
  );

  return (
    <div
      className={`pm-turn flex ${isUser ? "pm-turn--you justify-end" : "pm-turn--pm justify-start"}`}
    >
      <div
        onClick={markdown && onCite ? onCiteClick : undefined}
        // Who said what is told by shape first (a block against plain reading text), and each look
        // then dresses the two hooks (styles/chat.css).
        className={`pm-words min-w-0 text-[0.9375rem] leading-relaxed text-ink ${
          markdown ? "pm-inline-md" : "whitespace-pre-wrap"
        } ${
          isUser
            ? "pm-said max-w-[80%] rounded-[var(--radius)] bg-surface px-4 py-2.5"
            : "pm-answer w-full max-w-[42rem] px-1 py-1"
        }`}
      >
        {/* Author, for screen readers only: sighted users read it from left/right alignment + colour. */}
        <VisuallyHidden>
          {isUser ? `${say("You said:")} ` : `${say("Assistant said:")} `}
        </VisuallyHidden>
        {body}
      </div>
    </div>
  );
}

/** A polite, screen-reader-only announcement of the assistant's reply once it finishes streaming. The
 *  visible bubble updates on every token, which would flood assistive tech, so we announce the whole
 *  answer once when the stream ends instead. */
function StreamAnnouncer({ streaming }: { streaming: string | null }) {
  const [reply, setReply] = useState("");
  const lastRef = useRef("");
  useEffect(() => {
    if (streaming !== null) {
      lastRef.current = streaming;
    } else if (lastRef.current) {
      setReply(lastRef.current);
      lastRef.current = "";
    }
  }, [streaming]);
  return (
    <VisuallyHidden role="status" aria-live="polite">
      {reply}
    </VisuallyHidden>
  );
}

/** As long as the fold takes to open (`Collapsible`): a jump into it waits, or it would scroll inside the
 *  half-open box. */
const FOLD_MS = 220;

/** Where an answer comes from, behind one line that starts folded (Atlas, 30-12-2026: the list "takes up a
 *  lot of vertical room"): what it cites, and which parts of PM were looked in for it. */
function SourcesFold({
  title,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex justify-start" data-help="chat-sources">
      <div className="w-full min-w-0 max-w-[80%] px-1 text-xs text-ink3">
        <Collapsible
          open={open}
          onOpenChange={onOpenChange}
          title={<span className="text-xs text-ink3">{title}</span>}
        >
          <div className="flex flex-col gap-1.5 pt-1">{children}</div>
        </Collapsible>
      </div>
    </div>
  );
}

/** What stands in for the list under an answer that cited nothing: how much PM looked through, so
 *  "none cited" can't be read as "nothing was searched". */
function uncitedLine(citations: Citation[]): string {
  const count = (kinds: Citation["kind"] | Citation["kind"][], words: (n: number) => string) => {
    const n = citations.filter((c) => [kinds].flat().includes(c.kind)).length;
    return n ? [words(n)] : [];
  };
  const found = [
    ...count(["document", "online"], (n) => sayCount(n, "{n} file", "{n} files")),
    ...count("chat", (n) => sayCount(n, "{n} chat", "{n} chats")),
    ...count("web", (n) => sayCount(n, "{n} web page", "{n} web pages")),
  ];
  const last = found.pop();
  const all = found.length ? say("{join} and {last}", { join: sayCommas(found), last }) : last;
  return sayCount(
    citations.length,
    "Looked through {all}, not cited.",
    "Looked through {all}, none cited.",
    { all },
  );
}

/** The sources an answer cited, under the assistant bubble, each with the number it had in the
 *  prompt, so it still matches its `[n]` in the answer. Each item carries a ref so a clicked marker
 *  can scroll to + briefly highlight it. */
function Sources({
  citations,
  cited,
  itemRefs,
  flash,
  onOpenChatCitation,
  onCitationOpened,
}: {
  citations: Citation[];
  /** The numbers the answer cites, 1 to `citations.length`, in order. */
  cited: number[];
  itemRefs: RefObject<(HTMLLIElement | null)[]>;
  flash: number | null;
  onOpenChatCitation?: (conversationId: number, turnId: number | null) => void;
  /** Opening a source is an implicit relevance signal (card 10) — logged, never blocking the open. */
  onCitationOpened?: (documentId: number) => void;
}) {
  // A document citation opens the shared reader onto that document (mounted at app scope), so the user
  // can see what the answer drew from without leaving the conversation.
  const { openReaderById } = useReader();
  if (cited.length === 0) {
    return <p>{uncitedLine(citations)}</p>;
  }
  return (
    <ol className="flex flex-wrap gap-1.5">
      {cited.map((n) => {
        const i = n - 1;
        const c = citations[i];
        // A chat citation reads "from [chat], DATE" and opens the archived conversation at the
        // cited turn; a document citation opens that document in the reader (card 7E PR3); a web
        // page opens in the system browser.
        const chat =
          c.kind === "chat" && c.conversation_id !== null && onOpenChatCitation
            ? {
                dated: c.dated,
                open: onOpenChatCitation.bind(null, c.conversation_id, c.turn_id),
              }
            : null;
        return (
          <li
            key={n}
            // The list's own numbering, as read aloud, is the one shown.
            value={n}
            ref={(el) => {
              itemRefs.current[i] = el;
            }}
            title={
              c.kind === "web" || c.kind === "online"
                ? (c.url ?? undefined)
                : chat
                  ? say("Open this chat at the cited turn")
                  : (c.source_path ?? c.vault_path)
            }
            className="pm-source max-w-full break-words rounded-[var(--radius-sm)] border border-border bg-panel px-2 py-1 transition-colors duration-500 motion-reduce:transition-none"
            // A ring, and not a tint: some styles write a source in dark on paper in a dark window.
            style={flash === n ? { outline: "2px solid var(--accent)" } : undefined}
          >
            <span className="font-num text-ink3">[{n}]</span>{" "}
            {c.kind === "web" ? (
              <WebSource source={c} />
            ) : c.kind === "online" ? (
              <OnlineSource source={c} />
            ) : chat ? (
              <button type="button" onClick={() => chat.open()} className={SOURCE_LINK}>
                {say("from {title}{x}", {
                  title: c.title,
                  x: chat.dated ? `, ${formatDate(chat.dated)}` : "",
                })}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onCitationOpened?.(c.document_id);
                  openReaderById(c.document_id);
                }}
                className={SOURCE_LINK}
              >
                {c.title}
              </button>
            )}
            {c.kind === "document" && c.replaced_by && (
              <span
                className="text-ink3"
                title={say("Replaced by “{replacedBy}”", { replacedBy: c.replaced_by })}
              >
                {" "}
                {say("(old version)")}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Was this answer any good? (Stage-4 card 10.)
 *
 *  Two quiet buttons under a grounded answer. Nothing reads the signal yet — it accrues locally so a
 *  learned reranker has something to train on when that work lands, which it otherwise never would,
 *  because PM records no query-time relevance judgements anywhere. Clicking an already-set rating
 *  clears it, so the control is never a one-way door.
 *
 *  Deliberately unobtrusive: no prompt, no nag, no reward for answering. A rating that has to be
 *  coaxed is worse than no rating, because it is a judgement about being asked rather than about the
 *  answer. Only shown on answers that actually retrieved something of the person's own — there is
 *  nothing to judge the relevance of otherwise, and a search engine's results aren't PM's ranking to
 *  learn from. Whether the answer cited any of it makes no difference: retrieval that
 *  found nothing worth citing is exactly what this is for. */
function useAnswerRating(messageId: number, enabled: boolean) {
  const [rating, setRating] = useState<AnswerRating | null>(null);

  // Reflect any rating already stored, so it survives reopening the conversation.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void answerFeedback(messageId)
      .then((f) => {
        if (live) setRating(f.rating);
      })
      // A feedback readout is never worth surfacing an error over; the controls just render unset.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [messageId, enabled]);

  const choose = useCallback(
    (next: AnswerRating) => {
      const value = rating === next ? null : next;
      setRating(value); // optimistic: the control must feel instant, and nothing depends on the write
      void rateAnswer(messageId, value).catch(() => {});
    },
    [rating, messageId],
  );
  return { rating, choose };
}

function AnswerRatingControls({
  rating,
  choose,
}: {
  rating: AnswerRating | null;
  choose: (next: AnswerRating) => void;
}) {
  return (
    <div className="flex justify-start" data-help="chat-answer-rating">
      <div className="flex items-center gap-0.5">
        {(["up", "down"] as const).map((v) => {
          const on = rating === v;
          return (
            <IconButton
              key={v}
              // Chosen state is carried by the VARIANT, not by a colour in `className` — see the
              // `pressed` entry in IconButton for why the ad-hoc version silently did nothing. The
              // old control paired that dead class with a 👍 emoji, a full-colour glyph that ignores
              // `color` anyway, so a rating wrote to the database and showed no sign of it.
              variant={on ? "pressed" : "ghost"}
              aria-pressed={on}
              label={v === "up" ? say("This answer was helpful") : say("This answer missed")}
              title={
                on
                  ? say("Clear this rating")
                  : v === "up"
                    ? say("This answer was helpful")
                    : say("This answer missed")
              }
              onClick={() => choose(v)}
              className="px-1.5 py-0.5"
            >
              <ThumbIcon down={v === "down"} />
            </IconButton>
          );
        })}
      </div>
    </div>
  );
}

/** A thumb, drawn rather than typed. Inline SVG inherits `currentColor`, which is the whole point:
 *  it lets the selected state actually show, and it renders the same on all three webview engines
 *  instead of leaving each platform's emoji font to decide what a thumb looks like. */
function ThumbIcon({ down }: { down: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
      // One path, flipped for the thumbs-down, so the two can never drift out of proportion.
      style={down ? { transform: "rotate(180deg)" } : undefined}
    >
      <path d="M4.5 14V6.8L8.2 1.6a1.6 1.6 0 0 1 2.6 1.8L9.6 6.2h3.2a1.6 1.6 0 0 1 1.55 2l-1.35 4.6A2 2 0 0 1 11.05 14H4.5Z" />
      <path d="M4.5 6.8H2.6A1.1 1.1 0 0 0 1.5 7.9v5A1.1 1.1 0 0 0 2.6 14h1.9" />
    </svg>
  );
}

/** Developer mode only (card #395): a default-collapsed dropdown revealing the exact request PM sent
 *  to the API for this turn — the system instructions and the single bundled user/context message,
 *  verbatim. Rendered as raw text (a `<pre>`, not Markdown): this is the literal payload the model
 *  received, so it must not be reformatted. React escapes the text, so no untrusted-content concern. */
function PromptPanel({ messages }: { messages: PromptMessage[] }) {
  return (
    <details
      data-help="chat-prompt-inspect"
      className="max-w-[80%] rounded-[var(--radius-sm)] border border-border2 bg-surface text-xs"
    >
      <summary className="cursor-pointer select-none px-2 py-1 text-ink3 hover:text-ink">
        {sayCount(
          messages.length,
          "Prompt sent to the API · {n} message",
          "Prompt sent to the API · {n} messages",
        )}
      </summary>
      <div className="flex flex-col gap-2 border-t border-rule px-2 py-2">
        {messages.map((m, i) => (
          <div key={i}>
            <div className="font-mono text-xs text-ink3">{m.role}</div>
            <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[0.6875rem] leading-snug text-ink2">
              {m.content}
            </pre>
          </div>
        ))}
      </div>
    </details>
  );
}

/** A "Save as note" affordance under an assistant answer (Day and Everything). PM's own answers
 *  are no longer indexed as retrievable grounding (they'd otherwise let the model re-ground on its own
 *  earlier output), so a genuinely useful one is kept by promoting it to a real, searchable vault note.
 *  Reuses the pinboard note-ingest path, keyed on the message id so it is idempotent (saving twice
 *  re-embeds in place, never duplicates), with a soft "saved from a chat" date breadcrumb for
 *  provenance. The note is standalone — deleting the chat never removes it. */
type NoteState = "idle" | "saving" | "saved" | "error";

/** The save's state and the one function that runs it, for the button below an answer and the
 *  answer's right-click menu, so both show and respect the same "Saving…" and "Saved". */
function useSaveAnswer(message: Message) {
  const [state, setState] = useState<NoteState>("idle");
  const save = useCallback(async () => {
    if (state === "saving" || state === "saved") return;
    setState("saving");
    try {
      await saveAnswerAsNote(message);
      setState("saved");
    } catch {
      setState("error");
    }
  }, [state, message]);
  return { state, save };
}

const QUIET_ACTION =
  "min-h-6 min-w-6 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-ink3 transition-colors hover:text-ink disabled:cursor-default disabled:hover:text-ink3 motion-reduce:transition-none";

/** Copy sits under an answer because a message bubble can't take focus: the right-click menu has a Copy
 *  too, but that one is a shortcut to this button, not the only way to it. The label says "answer" so a
 *  list of buttons isn't a column of bare "Copy"s; min-h-6 is the 24px target. */
function CopyAnswerButton({ text }: { text: string }) {
  // The host speaks "Answer copied" through its live region; sighted users get the label flip for a
  // moment too, so a copy is never silent on screen.
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    copyViaHost(text, say("Answer copied"));
    setCopied(true);
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? undefined : say("Copy answer")}
      className={QUIET_ACTION}
    >
      {copied ? say("Copied ✓") : say("Copy")}
    </button>
  );
}

function SaveAsNoteButton({
  state,
  save,
  message,
}: {
  state: NoteState;
  save: () => void;
  message: Message;
}) {
  const label =
    state === "saving"
      ? say("Saving…")
      : state === "saved"
        ? say("Saved to notes ✓")
        : state === "error"
          ? say("Couldn't save — retry")
          : say("Save as note");
  // Said aloud whichever way the save ran: from the answer's menu, focus goes back to wherever the
  // menu was opened from, so the button's own "Saved" label is never read out.
  const said =
    state === "saved"
      ? say("Saved to notes")
      : state === "error"
        ? say("Couldn't save the answer")
        : "";
  return (
    <div className="flex flex-wrap gap-1" data-help="chat-answer-actions">
      <span role="status" className="sr-only">
        {said}
      </span>
      <CopyAnswerButton text={message.content} />
      <button
        type="button"
        onClick={save}
        disabled={state === "saving" || state === "saved"}
        className={QUIET_ACTION}
      >
        {label}
      </button>
    </div>
  );
}

/** Developer-mode grounding-confidence readout under an assistant answer (card #402): a compact,
 *  selectable/copy-pastable line showing the top rerank score, the active gate threshold, and whether
 *  the gate fired. The score is the calibration signal — read a few good vs. junk answers to find the
 *  threshold where they separate. It is the best FILE's score: web pages have none, and the line says so,
 *  or it would read as a verdict on an answer the web gave. */
function ConfidenceReadout({ confidence }: { confidence: GroundingConfidence }) {
  const top = confidence.top_score === null ? "— (ungrounded)" : confidence.top_score.toFixed(2);
  const thr = confidence.threshold === null ? "off" : confidence.threshold.toFixed(2);
  return (
    <div className="select-text font-num text-xs leading-snug text-ink3">
      {confidence.gated
        ? say("confidence, your files only · top {top} · threshold {thr} · gated yes", { top, thr })
        : say("confidence, your files only · top {top} · threshold {thr} · gated no", { top, thr })}
    </div>
  );
}

/** The gate's default threshold, mirrored from the backend (`db::DEFAULT_CONFIDENCE_THRESHOLD`) only to
 *  seed the control when a dev flips the gate back on. The backend is authoritative for the value
 *  actually applied — it uses this default whenever the setting is absent, so the gate is on for
 *  everyone without the frontend writing anything. */
const DEFAULT_CONFIDENCE_THRESHOLD = -8.5;

/** Developer-mode control (card #402) to tune the confidence gate live for calibration: the minimum top
 *  rerank score for PM to trust its grounding. ON by default at the calibrated threshold; a dev can
 *  change the number or switch the gate off. Off is an EXPLICIT toggle and the number box is disabled
 *  when off, so a stray click/blank can't silently arm a "gate everything" 0 (the old footgun). Reads
 *  the current value once; writes on change (stateless backend). */
function ConfidenceThresholdControl() {
  // `threshold`: null = gate off; a number = gate on at that score. `draft` mirrors the number box so a
  // dev can clear and retype without the committed value snapping around mid-edit.
  const [threshold, setThreshold] = useState<number | null>(null);
  const [draft, setDraft] = useState(String(DEFAULT_CONFIDENCE_THRESHOLD));
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    getSettings()
      .then((s) => {
        setThreshold(s.retrieval_confidence_threshold);
        if (s.retrieval_confidence_threshold !== null)
          setDraft(String(s.retrieval_confidence_threshold));
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);
  if (!loaded) return null;
  const on = threshold !== null;
  const commit = (v: number | null) => {
    setThreshold(v);
    setRetrievalConfidenceThreshold(v).catch(() => {});
  };
  const toggle = () => {
    if (on) {
      commit(null); // switch the gate off
    } else {
      const n = Number(draft);
      commit(draft.trim() !== "" && Number.isFinite(n) ? n : DEFAULT_CONFIDENCE_THRESHOLD);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
      <span className="font-semibold">{say("Confidence gate")}</span>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={on}
        className="rounded-[var(--radius-sm)] border border-ink4 bg-surface px-1.5 py-0.5 text-ink2 transition-colors hover:text-ink motion-reduce:transition-none"
      >
        {on ? say("on") : say("off")}
      </button>
      <input
        type="number"
        step="0.5"
        value={on ? draft : ""}
        disabled={!on}
        placeholder={String(DEFAULT_CONFIDENCE_THRESHOLD)}
        aria-label={say("Confidence-gate threshold")}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          const n = Number(raw.trim());
          if (raw.trim() !== "" && Number.isFinite(n)) commit(n);
        }}
        className="w-14 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-1 py-0.5 text-ink2 disabled:opacity-40"
      />
      <span>
        {on
          ? say("below {threshold}, PM treats sources as weak and hedges", { threshold })
          : say("off — sources always trusted")}
      </span>
    </div>
  );
}

/** How the provenance footer words who answered. A power-routed turn is a cloud reply the user's
 *  own On battery setting chose (#432) — said plainly, never as a failure. */
const SERVED_LABEL: Record<ServedBy, string> = {
  local: say("local"),
  cloud: say("cloud"),
  "cloud-on-battery": say("cloud, on battery"),
};

/** One message and, for a grounded assistant turn, its sources — wired so an inline
 *  `[n]` marker scrolls to and flashes source n. `highlight` flashes the whole turn when a chat
 *  citation navigated here to it (card 7E PR3); `registerBlock` lets the parent scroll it into view. */
// Memoised (F-50): while a reply streams, ChatView re-renders on every token — without this every
// prior turn's MessageBlock would re-render too. `registerBlock` and `onOpenChatCitation` are passed as
// STABLE callbacks and `highlight` is a plain bool, so a settled turn's props don't change token-to-token
// and React skips it. `message` is referentially stable (it comes from the unchanged `messages` array).
// `prompt` is stable too — a functional `prompts` update keeps existing turns' arrays by reference — and
// `showPrompt` is a plain bool, so the dev dropdown doesn't defeat the memo. `thought` holds the same
// way: the functional `thoughts` update keeps every earlier turn's object by reference.
const MessageBlock = memo(function MessageBlock({
  message,
  prompt,
  thought,
  thoughtFold,
  onThoughtFold,
  confidence,
  provider,
  webNote,
  lookedIn,
  showProvenance,
  showPrompt,
  onOpenChatCitation,
  highlight,
  registerBlock,
  knownTags,
}: {
  message: Message;
  prompt?: PromptMessage[];
  thought?: ChatThought;
  thoughtFold?: (id: number) => ThoughtFold | undefined;
  onThoughtFold?: (id: number, fold: ThoughtFold) => void;
  confidence?: GroundingConfidence;
  provider?: ServedBy;
  webNote?: string;
  lookedIn?: LookedIn;
  showProvenance?: boolean;
  showPrompt?: boolean;
  onOpenChatCitation?: (conversationId: number, turnId: number | null) => void;
  highlight?: boolean;
  registerBlock: (id: number, el: HTMLDivElement | null) => void;
  knownTags?: KnownMentions;
}) {
  const { atLeast } = useDepth();
  // A turn this session's Local AI answered is also known by the server's list; a stored reply only
  // by what its model's name says.
  const served = useServedList();
  const ranInCloud =
    provider === "local"
      ? inOllamaCloud(message.model, served)
      : !provider && namesACloudModel(message.model ?? "");
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  const [flash, setFlash] = useState<number | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);

  // What retrieval gave this answer (everything PM looked through), and which of it was cited.
  const citations = message.role === "assistant" ? (message.citations ?? []) : [];
  const grounded = atLeast("standard") && citations.length > 0;
  const looked = message.role === "assistant" ? lookedIn : undefined;
  const ratable = grounded && citations.some((c) => c.kind !== "web" && c.kind !== "online");
  const { cited } = useMemo(
    () => readCitations(message.content, citations.length),
    [message.content, citations.length],
  );
  const keepable =
    message.role === "assistant" && atLeast("standard") && message.content.trim() !== "";
  const { rating, choose: chooseRating } = useAnswerRating(message.id, ratable);
  const { state: noteState, save: saveNote } = useSaveAnswer(message);

  // The answer's menu: a right-click anywhere on its block, or the Menu key / Shift+F10 on a control
  // in it (a citation link, a source, the rating, Copy or Save: the bubble itself can't take focus).
  // Selected text and links in the answer keep their Copy and Open link beside the items.
  const onMenu = (e: MouseEvent) => {
    if (!keepable || !wantsAppMenu(e)) return;
    openContextMenu(
      e,
      say("Answer"),
      chatMessageMenuItems(message.content, {
        save: noteState === "idle" || noteState === "error" ? () => void saveNote() : undefined,
        rate: ratable ? { current: rating, choose: chooseRating } : undefined,
      }),
      { withFallback: true },
    );
  };

  const jumpToSource = (n: number) => {
    if (!itemRefs.current[n - 1]) return;
    const show = () => {
      itemRefs.current[n - 1]?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
      setFlash(n);
      window.setTimeout(() => setFlash((cur) => (cur === n ? null : cur)), 1500);
    };
    if (sourcesOpen) {
      show();
    } else {
      setSourcesOpen(true);
      window.setTimeout(show, FOLD_MS);
    }
  };

  return (
    <div
      ref={(el) => registerBlock(message.id, el)}
      onContextMenu={onMenu}
      className={`flex flex-col gap-1.5 rounded-[var(--radius)] transition-shadow duration-500 motion-reduce:transition-none ${
        highlight ? "ring-1 ring-[color-mix(in_oklab,var(--accent)_50%,transparent)]" : ""
      }`}
    >
      {message.role === "assistant" && thought && (
        <ThinkingBlock
          text={thought.text}
          seconds={thought.seconds}
          skipped={thought.skipped}
          fold={thoughtFold?.(message.id) ?? thought.fold}
          onFold={onThoughtFold ? (fold) => onThoughtFold(message.id, fold) : undefined}
        />
      )}
      <Bubble
        role={message.role}
        content={message.content}
        markdown={message.role === "assistant"}
        citationCount={grounded ? citations.length : 0}
        onCite={grounded ? jumpToSource : undefined}
        knownTags={message.role === "user" ? knownTags : undefined}
      />
      {/* At every Depth: the person asked for a web search and this answer went without one. */}
      {webNote && message.role === "assistant" && (
        <p className="px-1 text-xs text-ink3" data-help="chat-web-note">
          {webNote}
        </p>
      )}
      {/* At every Depth: what left for Brave without the person pressing Web. */}
      {message.web_searched && message.role === "assistant" && (
        <p className="px-1 text-xs text-ink3" data-help="chat-web-searched">
          {message.web_searched}
        </p>
      )}
      {(grounded || looked) && (
        <SourcesFold
          title={
            !grounded
              ? say("Sources")
              : cited.length > 0
                ? say("Sources ({n})", { n: cited.length })
                : say("Sources (none cited)")
          }
          open={sourcesOpen}
          onOpenChange={setSourcesOpen}
        >
          {grounded && (
            <Sources
              citations={citations}
              cited={cited}
              itemRefs={itemRefs}
              flash={flash}
              onOpenChatCitation={onOpenChatCitation}
              onCitationOpened={(documentId) => {
                void recordCitationClick(message.id, documentId).catch(() => {});
              }}
            />
          )}
          {/* At every Depth: which of the person's own things went to the model for this. */}
          {looked && (
            <div data-help="chat-looked-in">
              <p>{say("Looked in PM: {join}", { join: sayCommas(looked.parts) })}</p>
              {looked.mails.length > 0 && <MailLinks mails={looked.mails} />}
            </div>
          )}
        </SourcesFold>
      )}
      {(ratable || keepable) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {ratable && <AnswerRatingControls rating={rating} choose={chooseRating} />}
          {keepable && (
            <SaveAsNoteButton state={noteState} save={() => void saveNote()} message={message} />
          )}
        </div>
      )}
      {showPrompt && message.role === "assistant" && prompt && prompt.length > 0 && (
        <PromptPanel messages={prompt} />
      )}
      {showPrompt && message.role === "assistant" && confidence && (
        <ConfidenceReadout confidence={confidence} />
      )}
      {showProvenance && message.role === "assistant" && atLeast("standard") && message.model && (
        <p
          className="px-1 text-xs text-ink3"
          data-help="chat-provenance"
          title={
            provider === "cloud-on-battery"
              ? say("Sent to your cloud model because you were on battery.")
              : undefined
          }
        >
          {ranInCloud
            ? say("via {model} · runs in {ollamacloud}", {
                model: shortModel(message.model),
                ollamacloud: OLLAMA_CLOUD,
              })
            : say("via {model}{x}", {
                model: shortModel(message.model),
                x: provider ? ` · ${SERVED_LABEL[provider]}` : "",
              })}
        </p>
      )}
    </div>
  );
});

/** What PM picked up in this chat and would like to remember (#1713), at its end, with a yes or a no for each. */
function PickedUp({ conversation, onMore }: { conversation: number; onMore: () => void }) {
  const changes = useWaitingChanges(
    true,
    ({ origin }) => origin.from === "chat" && origin.conversation === conversation,
  );
  const many = changes.entries.length;
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    if (many > 0) more.current();
  }, [many]);
  if (many === 0) return null;
  return (
    <ul
      className="flex flex-col gap-2"
      aria-label={say("What PM picked up in this chat")}
      data-help="chat-picked-up"
    >
      <WaitingChanges {...changes} />
    </ul>
  );
}

export function ChatView({
  conversationId,
  messages,
  streaming,
  unsavedReply,
  streamingThought,
  thoughts,
  onLiveFold,
  onThoughtFold,
  thoughtFold,
  prompts,
  confidences,
  providers,
  webNotes,
  lookedIn,
  showProvenance,
  onOpenChatCitation,
  focusTurn,
}: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  const { atLeast } = useDepth();
  const { devMode } = useDevMode();
  // Per-turn refs so a chat citation that navigated here can scroll straight to its turn.
  const blockRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [flashMsg, setFlashMsg] = useState<number | null>(null);
  // The nonce of the focus request we've already handled, so a later message arriving (a reply
  // streaming in) doesn't yank the scroll back up to the old cited turn. Keyed on the nonce, not the
  // turn id, so re-clicking the *same* citation (fresh nonce) re-fires while streaming replies don't.
  const lastNonceRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Tag and milestone names that exist, so a `@mention` in a past turn can be shown as having
  // resolved (#276). Only ever used for display — a chat whose names fail to load renders its
  // messages exactly as it did before the feature. A milestone since renamed or deleted just reads as
  // the words that were typed.
  const [knownTags, setKnownTags] = useState<KnownMentions>({
    tags: [],
    milestones: [],
    accounts: [],
  });
  // Read on mount and again for each new message with an `@`: the composer offers what was added
  // beside an open chat, so the sent message has to know it too.
  const lastMentioning = messages.reduce<number | null>(
    (id, m) => (m.role === "user" && m.content.includes("@") ? m.id : id),
    null,
  );
  useEffect(() => {
    let live = true;
    listTags()
      .then((t) => {
        if (live) setKnownTags((k) => ({ ...k, tags: t.map((x) => x.name) }));
      })
      .catch(() => {});
    listMilestoneMentions()
      .then((m) => {
        // A hand-typed title or `title (project)` reaches a milestone too, and a name the menu
        // inserted last week may not be the one it would insert now.
        const names = m.flatMap((x) => [x.title, x.name, x.qualified]);
        if (live) setKnownTags((k) => ({ ...k, milestones: names }));
      })
      .catch(() => {});
    listAccountMentions()
      .then((a) => {
        if (live) setKnownTags((k) => ({ ...k, accounts: a.map((x) => x.name) }));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [lastMentioning]);

  // Stable callbacks so memoised MessageBlocks don't re-render every streaming token (F-50). The
  // citation handler reads the latest prop through a ref, so it stays referentially stable even if the
  // parent passes a fresh function each render.
  const onCiteRef = useRef(onOpenChatCitation);
  onCiteRef.current = onOpenChatCitation;
  const openCitation = useCallback(
    (conversationId: number, turnId: number | null) => onCiteRef.current?.(conversationId, turnId),
    [],
  );
  const registerBlock = useCallback((id: number, el: HTMLDivElement | null) => {
    if (el) blockRefs.current.set(id, el);
    else blockRefs.current.delete(id);
  }, []);

  // Snap to the newest turn when the message set changes (a new turn, or a conversation just opened).
  //
  // `block: "nearest"` is load-bearing, not a tidy-up. `scrollIntoView` scrolls EVERY scrollable
  // ancestor, and the document is always one of them — so the moment anything makes the page taller
  // than the viewport by even a pixel, the default `block: "start"` scrolls the whole app out of the
  // window and nothing scrolls it back. "nearest" moves only what actually needs to move, which for a
  // pinned-to-bottom transcript is the chat's own scroller and nothing else.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
  }, [messages]);
  // While a reply streams, only stay pinned to the bottom if the user is ALREADY near it — so they can
  // scroll up to read earlier turns mid-stream without being dragged back down every token (F-50).
  // `streamingThought` is a dependency too: while the model thinks, `streaming` stays "" and the
  // transcript would otherwise stop following the thought as it grows.
  useEffect(() => {
    if (streaming === null) return;
    const el = scrollRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
      endRef.current?.scrollIntoView({ behavior: "auto", block: "nearest" });
    }
  }, [streaming, streamingThought]);

  // Arrive on a cited turn: scroll it into view and flash it once (mirrors ProjectView's file focus).
  // Depends on `messages` too, so it still fires when the target conversation's turns load a tick after
  // the request is set. Declared after the scroll-to-bottom effect so it wins the final scroll position.
  useEffect(() => {
    if (focusTurn == null || focusTurn.nonce === lastNonceRef.current) return;
    const el = blockRefs.current.get(focusTurn.id);
    if (!el) return; // turns not loaded yet — the messages-dep re-run will catch it
    lastNonceRef.current = focusTurn.nonce;
    el.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    setFlashMsg(focusTurn.id);
    const clear = window.setTimeout(
      () => setFlashMsg((cur) => (cur === focusTurn.id ? null : cur)),
      2000,
    );
    return () => window.clearTimeout(clear);
  }, [focusTurn, messages]);

  const empty = messages.length === 0 && streaming === null;
  // Only meaningful while idle (a streaming reply means we're mid-flow, not resuming).
  const resumedOn =
    atLeast("standard") && streaming === null ? resumeMarkerDate(messages, Date.now()) : null;

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto">
      <div className="pm-chat mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
        {devMode && <ConfidenceThresholdControl />}
        {empty && (
          <div className="mx-auto mt-16 flex max-w-sm flex-col items-center gap-2 text-center">
            <h2 className="pm-h2">{say("Start a conversation.")}</h2>
            <p className="text-sm text-ink3">
              {say(
                "Ask anything. For your files, calendar or projects, PM asks before this chat may look. Type @ to point at a tag or milestone.",
              )}
            </p>
            {/* The box is the host's, a sibling of this scroller. */}
            <Button
              variant="secondary"
              onClick={() =>
                scrollRef.current?.parentElement
                  ?.querySelector<HTMLTextAreaElement>("[data-composer] textarea")
                  ?.focus()
              }
            >
              {say("Write a message")}
            </Button>
          </div>
        )}
        {resumedOn && (
          <div className="flex justify-center" data-help="chat-resumed">
            <span className="pm-resumed rounded-full bg-surface px-3 py-1 text-xs text-ink3">
              {say("Resumed · last active {resumedOn}", { resumedOn })}
            </span>
          </div>
        )}
        {messages.map((m) => (
          <MessageBlock
            key={m.id}
            message={m}
            prompt={prompts?.[m.id]}
            thought={thoughts?.[m.id]}
            thoughtFold={thoughtFold}
            onThoughtFold={onThoughtFold}
            confidence={confidences?.[m.id]}
            provider={providers?.[m.id]}
            webNote={webNotes?.[m.id]}
            lookedIn={lookedIn?.[m.id]}
            showProvenance={showProvenance}
            showPrompt={devMode}
            onOpenChatCitation={openCitation}
            highlight={flashMsg === m.id}
            registerBlock={registerBlock}
            knownTags={knownTags}
          />
        ))}
        {/* One column with the settled turn's spacing (MessageBlock's gap-1.5), so the reply does
            not jump when the finished turn replaces the streaming one. */}
        {streaming !== null && (
          <div className="flex flex-col gap-1.5">
            {streamingThought && (
              <LiveThinkingBlock thought={streamingThought} onFold={onLiveFold} />
            )}
            {/* No second busy indicator: while the model is thinking and no answer has arrived, the
                live block IS the progress, so the empty "…" bubble is not drawn. */}
            {!(streamingThought && streaming === "") && (
              <Bubble role="assistant" content={streaming} markdown />
            )}
          </div>
        )}
        {streaming === null && unsavedReply && (
          <div
            className="flex flex-col gap-1.5"
            // As a saved answer's, with Copy alone: there is nothing kept to rate or make a note of.
            onContextMenu={(e) => {
              if (!wantsAppMenu(e)) return;
              const items = chatMessageMenuItems(unsavedReply, {});
              openContextMenu(e, say("Answer"), items, { withFallback: true });
            }}
          >
            <Bubble role="assistant" content={unsavedReply} markdown />
            <div className="flex items-center justify-between gap-3">
              <p role="status" className="px-1 text-xs font-medium text-st-due">
                {say(
                  "Not saved. Copy this reply if you want to keep it: it goes when you send the next message or close PM.",
                )}
              </p>
              <CopyAnswerButton text={unsavedReply} />
            </div>
          </div>
        )}
        <StreamAnnouncer streaming={streaming} />
        {conversationId != null && (
          <PickedUp
            key={conversationId}
            conversation={conversationId}
            onMore={() => {
              // In sight for who is at the end of the chat, and nobody is pulled there from further up.
              const el = scrollRef.current;
              if (el && el.scrollHeight - el.scrollTop - el.clientHeight < el.clientHeight / 2)
                endRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
            }}
          />
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
