// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listAccountMentions, listMilestoneMentions, listTags } from "../lib/ipc";
import {
  completeMention,
  matchAccounts,
  matchMilestones,
  matchTags,
  mentionAtCaret,
} from "../lib/mentions";
import type { AccountMention, MilestoneMention, TagSummary, WebChoice } from "../lib/types";
import { useWebSearchOffered } from "../lib/webSearch";
import { MentionSuggest } from "./MentionSuggest";
import { WebToggle } from "./WebToggle";
import { Button, Textarea } from "./ui";
import { say } from "../kit/lib/words";

interface Props {
  disabled: boolean;
  /**
   * A reply is still streaming, so pressing Enter QUEUES the message rather than sending it (#152).
   *
   * The box says so, rather than leaving the user to discover it. An input that silently changes
   * what its Enter key does — and looks identical either way — is the thing people report as "it
   * ignored me": the queue was built precisely so typing mid-answer is never refused, and an
   * unchanged "Ask anything…" is the one remaining reason to believe it was.
   */
  busy?: boolean;
  /**
   * The queue stopped because a message didn't send (`SendQueue.stalled`). Enter still queues, but
   * it also starts the queue again from the message that is waiting first, so the box says that; and
   * a full queue won't clear by itself, so the box doesn't tell anyone to wait for it.
   */
  stalled?: boolean;
  /** `web`: what this message (and no other) asks of the web, by the Web button. */
  onSend: (text: string, web: WebChoice) => void;
  /** Compact chat tools anchored at the FAR LEFT of the row (the context meter first) — they and the
   *  matching {@link rightTools} bracket the input·send cluster so the input stays visually
   *  centered. A fragment, not a wrapper: how many there are decides from which width there is room
   *  beside the input (`tools-beside`, index.css). Absent tools simply render nothing. */
  leftTools?: ReactNode;
  /** Compact chat tool anchored at the FAR RIGHT of the row (retrieval-explain). See {@link leftTools}. */
  rightTools?: ReactNode;
}

export function Composer({ disabled, busy, stalled, onSend, leftTools, rightTools }: Props) {
  const [text, setText] = useState("");
  // The Web button. What it was pressed to is this draft's: held here, never stored, at rest again once
  // the message is sent. It rests off, or at "auto" where the person lets PM decide. There is no button
  // without a key, or with web search switched off in Settings.
  const webResting = useWebSearchOffered();
  const [pressedWeb, setPressedWeb] = useState<WebChoice | null>(null);
  useEffect(() => {
    // Taken away, given back or resting otherwise, it comes back at rest: pressing it is the only
    // thing that turns it on.
    setPressedWeb(null);
  }, [webResting]);
  const web: WebChoice = webResting === null ? "off" : (pressedWeb ?? webResting);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The tallest the input may grow before it scrolls internally: 40% of the chat pane, so a long
  // draft never buries most of the history. Measured from the enclosing chat <main> (the composer
  // root's parent) so it adapts to the global chat and the narrower per-project chat alike.
  const [maxHeight, setMaxHeight] = useState<number>();

  // `@tag` (#276). Typing `@` offers the tags that exist; picking one inserts it. The pin itself is
  // read server-side from the sent message, so this list is discovery, never the mechanism — a
  // typed mention works with the panel closed, and a failure to load tags costs nothing.
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  // Escape dismisses the list for the token the caret is sitting in. A REF, not state: the key-up
  // for that very same Escape press has to see it, and by then React has already re-rendered with
  // the list closed — so a guard that asked "is the list open?" would read the wrong value and let
  // key-up re-read the token, putting the list straight back up. The caret has not moved, so
  // without this Escape could never close the list at all.
  const dismissed = useRef(false);
  const [active, setActive] = useState(0);
  const listboxId = useId();
  const optionId = (i: number) => `${listboxId}-opt-${i}`;
  const [milestones, setMilestones] = useState<MilestoneMention[]>([]);
  const shownTags = mentionQuery === null ? [] : matchTags(tags, mentionQuery);
  const shownMilestones = mentionQuery === null ? [] : matchMilestones(milestones, mentionQuery);
  const [accounts, setAccounts] = useState<AccountMention[]>([]);
  const shownAccounts = mentionQuery === null ? [] : matchAccounts(accounts, mentionQuery);
  // One list to the arrow keys: the tags, the milestones, then the accounts.
  const suggestions = [...shownTags, ...shownMilestones, ...shownAccounts];
  const open = suggestions.length > 0;
  // Clamped at the point of use: the highlight is reset by an effect, which runs after the render
  // that shortened the list, so for one render `active` can point past the end.
  const activeIndex = Math.min(active, Math.max(suggestions.length - 1, 0));

  // Loaded once per mount rather than per keystroke: the registry is small, and a fetch on every
  // `@` would put a round-trip between the keypress and the list.
  useEffect(() => {
    let live = true;
    listTags()
      .then((t) => {
        if (live) setTags(t);
      })
      .catch(() => {
        /* discovery sugar — a chat that cannot list tags still sends fine */
      });
    return () => {
      live = false;
    };
  }, []);

  // Milestones are read as each `@` is typed, not once: they are added and ticked off beside an
  // open chat. The tags are already on screen while this arrives, and it lands below them.
  const mentioning = mentionQuery !== null;
  useEffect(() => {
    if (!mentioning) return;
    let live = true;
    listMilestoneMentions()
      .then((m) => {
        if (live) setMilestones(m);
      })
      .catch(() => {
        /* as with the tags: discovery only */
      });
    listAccountMentions()
      .then((a) => {
        if (live) setAccounts(a);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [mentioning]);

  // Re-read the token under the caret after any change to the text or the caret position.
  //
  // It deliberately does NOT reset the highlight. It runs on key-UP too, which is the same physical
  // keypress the arrow keys were handled on in key-DOWN: resetting here put the highlight straight
  // back to the first row every time someone pressed Down, so the list could not be walked at all.
  // Resetting belongs with the thing that invalidates the highlight — the query changing — which is
  // the effect below.
  const syncMention = useCallback((value: string, caret: number | null) => {
    const at = caret === null ? null : mentionAtCaret(value, caret);
    // Leaving the token ends the dismissal, so the next `@` gets a fresh list.
    if (!at) dismissed.current = false;
    setMentionQuery(at && !dismissed.current ? at.query : null);
  }, []);

  // A new query means a new list, so the old highlight index means nothing (and may not even exist
  // any more). Keyed on the query, so a keystroke that leaves the token unchanged leaves the
  // highlight where the user put it.
  useEffect(() => {
    setActive(0);
  }, [mentionQuery]);

  function pick(name: string) {
    const el = textareaRef.current;
    if (!el) return;
    const at = mentionAtCaret(text, el.selectionStart ?? text.length);
    if (!at) return;
    const next = completeMention(text, at, name);
    setText(next.text);
    setMentionQuery(null);
    // The caret has to be restored after React has painted the new value, or it lands at the end.
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  }

  // Grow the textarea to fit its content, capped at `cap`px; past that it scrolls inside. Reset to
  // auto first so it can also shrink as the draft gets shorter (and back to one row on send).
  const autosize = useCallback((cap: number) => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
    el.style.overflowY = el.scrollHeight > cap ? "auto" : "hidden";
  }, []);

  useEffect(() => {
    const main = rootRef.current?.parentElement;
    if (!main) return;
    // 40% of the chat pane, remeasured on any resize. Re-grow directly here too: a WIDTH-only change
    // rewraps the draft (changing scrollHeight) without changing clientHeight, so maxHeight — and the
    // effect below — wouldn't fire, and the box would clip until the next keystroke.
    const update = () => {
      const cap = Math.round(main.clientHeight * 0.4);
      setMaxHeight(cap);
      autosize(cap);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(main);
    return () => ro.disconnect();
  }, [autosize]);

  // Re-grow on every content change (and when the cap first lands), shrinking back to one row on send.
  useLayoutEffect(() => {
    autosize(maxHeight ?? Infinity);
  }, [text, maxHeight, autosize]);

  function submit() {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed, web);
    setText("");
    setPressedWeb(null);
    setMentionQuery(null);
  }

  return (
    // `relative z-20`: on some web engines a container is a stacking context, on others it isn't. With a
    // level of its own the context meter's panel is above the project's side panel on all of them.
    <div ref={rootRef} className="@container relative z-20 border-t border-rule p-4">
      {/* The input·send cluster is capped to exactly the conversation column width (ChatView's
          max-w-3xl = 48rem) and centered by the 1fr gutters, so it sits directly under the message
          column; the Context/Explain tools live in those gutters, hugging the cluster from outside.
          Where the gutters are too narrow for them they get a row of their own above the input, in the
          same column.
          `tools-beside` (index.css) knows from which width, by the pane and not the window, because a
          project's side panel narrows the pane too. */}
      <div
        className="group/composer mx-auto grid max-w-[48rem] grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2 tools-beside:max-w-none tools-beside:grid-cols-[1fr_minmax(0,48rem)_1fr]"
        data-help="chat-composer"
        data-composer
      >
        {/* Left gutter — Context meter hangs just outside the conversation width, hugging the cluster.
            min-w-0 lets both gutters take an equal fr share, so the cluster stays centered under the
            column. Should they still not fit, one goes on a line ABOVE the first (wrap-reverse) rather
            than out of the pane. */}
        <div
          data-composer-tools
          className="flex min-w-0 flex-wrap items-center gap-2 not-empty:pb-2 tools-beside:flex-wrap-reverse tools-beside:justify-end tools-beside:pb-0"
        >
          {leftTools}
        </div>

        {/* Center — input·send, exactly the conversation column width and centered under it.
            `relative` anchors the `@` suggestion panel to this cluster. */}
        <div className="pm-compose relative col-span-2 row-start-2 flex items-end gap-2 rounded-[var(--radius)] border border-ink4 bg-bg p-1 tools-beside:col-span-1 tools-beside:col-start-2 tools-beside:row-start-1">
          <MentionSuggest
            items={shownTags}
            milestones={shownMilestones}
            accounts={shownAccounts}
            active={activeIndex}
            listboxId={listboxId}
            optionId={optionId}
            onPick={pick}
            onHover={setActive}
          />
          <Textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // Typing more of the name asks for the list again; moving the caret around a token
              // that was dismissed does not.
              dismissed.current = false;
              syncMention(e.target.value, e.target.selectionStart);
              // Resize in the same event the value changes so the box grows AND shrinks immediately —
              // including when text is deleted or cleared, not just on the next layout pass.
              autosize(maxHeight ?? Infinity);
            }}
            // Arrow keys and clicks move the caret without changing the value, so the suggestion
            // list has to follow them too — otherwise it would keep offering completions for a
            // token the caret has already left.
            onKeyUp={(e) => syncMention(e.currentTarget.value, e.currentTarget.selectionStart)}
            onClick={(e) => syncMention(e.currentTarget.value, e.currentTarget.selectionStart)}
            onBlur={() => setMentionQuery(null)}
            onKeyDown={(e) => {
              // While the list is open it owns the arrow keys, Enter, Tab and Escape. Enter is the
              // one that matters: it must complete the mention rather than send a half-typed one.
              if (open) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive(Math.min(activeIndex + 1, suggestions.length - 1));
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive(Math.max(activeIndex - 1, 0));
                  return;
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  pick(suggestions[activeIndex].name);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  dismissed.current = true;
                  setMentionQuery(null);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={open ? optionId(activeIndex) : undefined}
            rows={1}
            placeholder={
              disabled
                ? stalled
                  ? say("The queue has stopped. Start it again or remove a message above.")
                  : say("Waiting for the queue to clear…")
                : stalled && !busy
                  ? say("Queue a message…  (Enter sends the waiting ones first)")
                  : busy
                    ? say("Queue a message…  (Enter to queue, @ for a tag or milestone)")
                    : say("Ask anything…  (Enter to send, @ for a tag or milestone)")
            }
            className="min-w-0 flex-1 px-3 py-2"
          />
          {/* Beside Send and not with the other tools: it is about this one message, and here there is
              room for it at every width. */}
          {webResting && (
            <div className="flex h-9 shrink-0 items-center">
              <WebToggle value={web} decides={webResting === "auto"} onChange={setPressedWeb} />
            </div>
          )}
          <Button variant="primary" size="lg" onClick={submit} disabled={disabled || !text.trim()}>
            {busy || stalled ? say("Queue") : say("Send")}
          </Button>
        </div>

        {/* Right gutter — Explain tool, hugging the cluster's right edge (see left gutter re min-w-0). */}
        <div className="col-start-2 row-start-1 flex min-w-0 items-center justify-start not-empty:pb-2 tools-beside:col-start-3 tools-beside:pb-0">
          {rightTools}
        </div>
      </div>
    </div>
  );
}
