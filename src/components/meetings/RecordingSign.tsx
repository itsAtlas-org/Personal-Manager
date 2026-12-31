// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// That PM records a meeting (#1271), in the title bar: the one place that is there on every tab, in both
// windows, under a dialog and on the lock screen. So nobody has to wonder whether the microphone is on, and
// Stop is one press away.

import { useState } from "react";

import { stopMeeting } from "../../lib/ipc";
import { clock, meetingsTab, showMeeting, useFollowMeeting, useMeeting } from "../../lib/recording";
import { Button, Tooltip, VisuallyHidden } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

export function RecordingSign() {
  useFollowMeeting();
  const meeting = useMeeting();
  const [stopping, setStopping] = useState(false);
  const on = meeting?.stage === "recording";
  if (!on && stopping) setStopping(false);

  const open = meetingsTab();
  return (
    <>
      <VisuallyHidden role="status">{on ? say("PM is recording a meeting") : ""}</VisuallyHidden>
      {on && (
        <div className="flex items-center gap-2 pl-2 text-xs text-st-due">
          <span
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 rounded-full bg-current motion-safe:animate-pulse"
          />
          {open ? (
            <Tooltip label={say("Open Meetings")} placement="below">
              <button type="button" onClick={open} className="font-medium hover:underline">
                {sayWith("Recording <span>{seconds}</span>", {
                  span: (c) => <span className="font-num">{c}</span>,
                  seconds: clock(meeting.seconds),
                })}
              </button>
            </Tooltip>
          ) : (
            <span className="font-medium">
              {sayWith("Recording <span>{seconds}</span>", {
                span: (c) => <span className="font-num">{c}</span>,
                seconds: clock(meeting.seconds),
              })}
            </span>
          )}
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
        </div>
      )}
    </>
  );
}
