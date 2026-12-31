// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pill that floats above the other windows while PM records a meeting: the whole page of its window
// (`?window=pill`, `pill.rs`), which main.tsx mounts instead of the app.
//
// It is as small as it looks: a strip of 48 px, and the last words under it when the user wants them. So its
// parts are in pixels and a tooltip is the window's own (`title`), because nothing can reach over its edge.
// All of it but the buttons moves the window.
//
// Like the briefing's, this window calls PM's own commands and nothing else (capabilities/pill.json).

import { useState } from "react";

import { MeetingLines } from "./components/meetings/MeetingLines";
import { Button, ErrorBoundary, IconButton, VisuallyHidden } from "./components/ui";
import { WordsIcon } from "./components/ui/ActionIcons";
import { GripIcon } from "./kit/ui/GripIcon";
import { showInMainWindow, stopMeeting } from "./lib/ipc";
import { useMeetingPill } from "./lib/meetingPill";
import { clock, showMeeting, useFollowMeeting, useMeeting } from "./lib/recording";
import type { Meeting } from "./lib/types";
import { ThemeProvider } from "./theme";
import { say } from "./kit/lib/words";

export function PillRoot() {
  useFollowMeeting();
  const meeting = useMeeting();
  return (
    <ThemeProvider>
      <ErrorBoundary what={say("The recording")}>
        {/* Rust takes the window away a moment after the recording ends. */}
        {meeting?.stage === "recording" && <Pill meeting={meeting} />}
      </ErrorBoundary>
    </ThemeProvider>
  );
}

function Pill({ meeting }: { meeting: Meeting }) {
  const { pill, choose } = useMeetingPill();
  const [stopping, setStopping] = useState(false);
  const words = pill?.words ?? false;
  return (
    <div
      data-tauri-drag-region="deep"
      // The browser's menu (Back, Reload) has no business here, and no room.
      onContextMenu={(e) => e.preventDefault()}
      className="pm-pill group relative flex h-full cursor-default select-none flex-col overflow-hidden rounded-[24px] border border-border2 bg-panel text-ink"
    >
      <VisuallyHidden role="status">{say("PM is recording a meeting")}</VisuallyHidden>
      <span
        aria-hidden
        title={say("Drag to move this")}
        className="absolute left-0 top-0 grid h-[46px] w-[18px] cursor-grab place-items-center pl-[4px] text-ink3 opacity-0 group-hover:opacity-100"
      >
        <GripIcon />
      </span>
      <div className="flex h-[46px] shrink-0 items-center gap-[10px] pl-[20px] pr-[8px]">
        <span
          aria-hidden
          className="h-[10px] w-[10px] shrink-0 rounded-full bg-st-due motion-safe:animate-pulse"
        />
        <button
          type="button"
          title={say("Open Meetings in PM")}
          onClick={() => void showInMainWindow({ view: "meetings" }).catch(() => {})}
          className="shrink-0 font-num text-[14px] font-medium hover:underline"
        >
          {clock(meeting.seconds)}
        </button>
        {meeting.why ? (
          <span
            title={meeting.why}
            className="line-clamp-2 min-w-0 flex-1 text-[11px] leading-[1.25] text-st-due"
          >
            {meeting.why}
          </span>
        ) : (
          <Wave loud={meeting.heard} />
        )}
        <span className="flex shrink-0 items-center gap-[4px]">
          <IconButton
            label={words ? say("Hide the words") : say("Show the words")}
            aria-pressed={words}
            variant={words ? "pressed" : "ghost"}
            disabled={!pill}
            onClick={() => choose({ words: !words })}
          >
            <WordsIcon />
          </IconButton>
          <Button
            variant="secondary"
            size="xs"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              stopMeeting()
                .then(showMeeting)
                .catch(() => setStopping(false));
            }}
          >
            {say("Stop")}
          </Button>
          <IconButton
            label={say("Hide this pill. PM goes on recording")}
            disabled={!pill}
            onClick={() => choose({ on: false })}
          >
            <span aria-hidden className="text-[14px] leading-none">
              ✕
            </span>
          </IconButton>
        </span>
      </div>
      {words && <Words meeting={meeting} />}
    </div>
  );
}

/** How high each bar goes, of the loudest. */
const BARS = [0.3, 0.55, 0.85, 0.5, 1, 0.7, 0.4, 0.9, 0.6, 1, 0.45, 0.75, 0.35, 0.6, 0.3];
/** A quiet room is below it. */
const QUIET = 0.12;

/** A wave that is still while PM hears nothing. */
function Wave({ loud }: { loud: number }) {
  return (
    <span
      aria-hidden
      data-hears={loud > QUIET || undefined}
      className="pm-wave min-w-0 flex-1"
      style={{ "--loud": Math.min(1, loud * 1.3) } as React.CSSProperties}
    >
      {BARS.map((share, i) => (
        <span
          key={i}
          style={{ "--share": share, animationDelay: `${i * -0.14}s` } as React.CSSProperties}
        />
      ))}
    </span>
  );
}

/** The last words, the newest at the bottom, where the eye is. */
function Words({ meeting }: { meeting: Meeting }) {
  const none = meeting.words.length === 0 && meeting.saying.length === 0;
  return (
    <div className="pm-pill-words flex min-h-0 flex-1 flex-col justify-end gap-[6px] overflow-hidden px-[16px] pb-[14px] [overflow-wrap:anywhere]">
      {none && (
        <p className="mb-auto text-ink3">{say("The words appear here as they are said.")}</p>
      )}
      <MeetingLines meeting={meeting} className="shrink-0" />
    </div>
  );
}
