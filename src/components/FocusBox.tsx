// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus box: one line, typed in plain words. It is on the Focus tab and under the briefing in the
// always-on-top window (PopoverRoot), which is why it stands on its own: that window doesn't load the
// app, so this file may only bring along what the window has already (PM's own commands and the shared
// controls). It opens nothing itself. Where a question or a project goes is its host's to say.

import { useSyncExternalStore } from "react";
import { addPreference, askAboutPm, devModeState, resolveFlag, routeFocusInput } from "../lib/ipc";
import { ask, useFocusTalk } from "../lib/focusTalk";
import { useFocusReplies } from "../lib/focusPrefs";
import type { FocusRoute } from "../lib/types";
import { formatDateOnly } from "../lib/format";
import { useTheme } from "../theme";
import { ConfirmRow } from "./ConfirmRow";
import { FocusAnswer } from "./FocusAnswer";
import { Button, Input } from "./ui";

interface Draft {
  text: string;
  /** What PM asks before it goes on. */
  pending: FocusRoute | null;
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
async function answer(line: string, send?: Parameters<typeof ask>[1]) {
  set(EMPTY);
  const back = (note: string) => set({ note, text: draft.text || line });
  try {
    if (!(await ask(line, send))) back("Stopped.");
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
 *  goes to a chat, which can search the web, before a press.
 *
 *  A line about PM itself (#1478) is answered under the box too, from what the page knows of PM.
 *
 *  `onAsk` and `onOpenProject` may say how it went: the box waits for a promise, keeps the line when it
 *  is refused and shows why. */
export function FocusBox({
  onAsk,
  onOpenProject,
  onResolved,
  className = "",
  compact = false,
}: {
  onAsk: (text: string) => void | Promise<void>;
  onOpenProject: (project: string) => void | Promise<void>;
  onResolved: () => void;
  className?: string;
  /** For a narrow window: a shorter hint, and a question's buttons under it, not beside it. */
  compact?: boolean;
}) {
  const { text, pending, note, busy } = useSyncExternalStore(subscribe, () => draft);
  const talk = useFocusTalk();
  const answering = talk.running !== null;
  const texting = useFocusReplies() === "texting";
  const { depth } = useTheme();

  /** Do something with the line, and say what went wrong where it did. */
  async function run(work: () => Promise<void>) {
    set({ busy: true });
    try {
      await work();
    } catch (e) {
      set({ note: String(e) });
    } finally {
      set({ busy: false });
    }
  }

  async function submit() {
    const line = text.trim();
    if (!line || busy || answering) return;
    set({ note: null, pending: null });
    let mine: (() => Promise<void>) | null = null;
    await run(async () => {
      const route = await routeFocusInput(line);
      switch (route.kind) {
        case "resolve":
        case "prefer":
        case "choose":
          set({ pending: route }); // stage it — the strip below goes on with it
          break;
        case "answer":
          mine = () => answer(route.text);
          break;
        case "about_pm":
          mine = () =>
            answer(route.text, async () => {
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
          set({ text: "" });
          break;
        case "edit":
          if (route.project) {
            await onOpenProject(route.project); // the project's view
            set({ text: "" });
          } else {
            set({ note: "Open the project to edit its milestones." });
          }
          break;
        case "change":
          set({ note: "PM can't add or change things from this box yet." });
          break;
        case "unclear":
          set({ note: "Not sure what to do with that — try rephrasing, or ask it as a question." });
          break;
      }
    });
    await (mine as (() => Promise<void>) | null)?.();
  }

  const confirmPending = () =>
    run(async () => {
      if (pending?.kind === "resolve") {
        await resolveFlag(pending.flag_id);
        set({ note: `Marked done: ${pending.label}` });
        onResolved(); // regenerate the briefing so the resolved flag drops out of it
      } else if (pending?.kind === "prefer") {
        const { scope, entity_id, condition, value, ends_on } = pending.draft;
        await addPreference(scope, entity_id, condition, value, ends_on);
        set({ note: "Saved — PM will keep that in mind." });
      }
      set({ pending: null, text: "" });
    });

  const askInChat = (line: string) =>
    run(async () => {
      await onAsk(line);
      set({ pending: null, text: "" });
    });

  const answers = <FocusAnswer talk={talk} compact={compact} texting={texting} />;
  return (
    <div className={`pm-box ${className}`} data-help="focus-box">
      {texting && answers}
      <div className="pm-box-field flex items-center gap-2">
        <Input
          value={text}
          onChange={(e) =>
            set({
              text: e.target.value,
              // Where to look was asked about the line as it was.
              ...(pending?.kind === "choose" && { pending: null }),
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
          aria-label="Tell PM what changed, or ask"
          placeholder={
            compact
              ? "Mark done, or ask…"
              : "Mark something done, set a reminder preference, or ask…"
          }
          data-help="focus-box-input"
        />
        <Button
          variant="secondary"
          onClick={() => void submit()}
          disabled={busy || answering || !text.trim()}
        >
          {busy ? "…" : "Go"}
        </Button>
      </div>

      {pending?.kind === "resolve" && (
        <ConfirmRow
          prompt={
            <>
              Mark <span className="font-medium text-ink2">{pending.label}</span> as done?
            </>
          }
          yes={{ label: "Mark done" }}
          onYes={() => void confirmPending()}
          onNo={() => set({ pending: null })}
          busy={busy}
          compact={compact}
        />
      )}
      {pending?.kind === "prefer" && (
        <ConfirmRow
          prompt={
            <>
              Remember: <span className="font-medium text-ink2">“{pending.draft.value}”</span>
              {pending.draft.project_name ? ` · for ${pending.draft.project_name}` : ""}
              {pending.draft.condition ? ` · when ${pending.draft.condition}` : ""}
              {pending.draft.ends_on ? ` · until ${formatDateOnly(pending.draft.ends_on)}` : ""}
            </>
          }
          yes={{ label: "Save" }}
          onYes={() => void confirmPending()}
          onNo={() => set({ pending: null })}
          busy={busy}
          compact={compact}
        />
      )}
      {pending?.kind === "choose" && (
        <ConfirmRow
          prompt={
            pending.world
              ? "This looks like one for the web. A chat gets exactly this line."
              : "Where should PM look? A chat gets exactly this line."
          }
          yes={{ label: "Ask in Chat" }}
          no={{ label: "Answer from PM", equal: true }}
          onYes={() => void askInChat(pending.text)}
          onNo={() => void answer(pending.text)}
          busy={busy || answering}
          compact={compact}
        />
      )}
      {note && !pending && (
        <p role="status" className="mt-2 text-sm text-ink2 [overflow-wrap:anywhere]">
          {note}
        </p>
      )}
      {!texting && answers}
    </div>
  );
}
