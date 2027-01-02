// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opens what a line of the briefing is about, in the main window (#1454): a task in PM's own task editor,
// a file in the reader, and the rest where it lives. It sits under the reader, which it uses, and holds the
// task editor, so a click works on every tab the briefing shows on. The briefing window asks for the same
// through `show_in_main_window`, and `asked` is how that arrives.

import { useCallback, useEffect, useRef, useState } from "react";
import { calendarEvent, listTasks } from "../lib/ipc";
import { dismissLinkFailure, openLink, showLinkFailure } from "../lib/linkFailure";
import type { ModView } from "../lib/nav";
import { readPlace, type Place } from "../lib/pmGuide";
import { useReader } from "../lib/reader";
import { readTarget, useTargetOpener, type MailListName, type Target } from "../lib/targets";
import type { CalendarEvent, Task } from "../lib/types";
import { TaskEditor } from "./tasks/TaskEditor";
import { say } from "../kit/lib/words";

interface OpenTargetsProps {
  /** What another window asked to open; a new `nonce` asks again. */
  asked: { target: Target; nonce: number } | null;
  onOpenProject: (name: string) => void;
  onOpenEvent: (event: CalendarEvent) => void;
  onOpenChat: (id: number) => void;
  onOpenPerson: (uid: string) => void;
  /** One mail, or a list in the Mail tab. */
  onOpenMail: (what: number | MailListName) => void;
  onOpenPlace: (place: Place) => void;
  onOpenMod: (view: ModView) => void;
  /** Before anything of PM's opens: Settings, where the assistant's lines have links too, would lie over it. */
  onLeaveSettings?: () => void;
}

const PUBLIC_LIST = "https://github.com/itsAtlas-org/Personal-Manager/issues";
const GONE = say("PM can't find that any more. It may have been deleted since this was written.");

export function OpenTargets({ asked, ...to }: OpenTargetsProps) {
  const { openReaderById } = useReader();
  const [task, setTask] = useState<Task | null>(null);
  const toRef = useRef(to);
  toRef.current = to;

  const open = useCallback(
    async (target: Target) => {
      dismissLinkFailure();
      const staysHere = ["place", "public", "online"].includes(target.kind);
      if (!staysHere) toRef.current.onLeaveSettings?.();
      const {
        onOpenProject,
        onOpenEvent,
        onOpenChat,
        onOpenPerson,
        onOpenMail,
        onOpenPlace,
        onOpenMod,
      } = toRef.current;
      switch (target.kind) {
        case "project":
          return onOpenProject(target.name);
        case "milestone":
          return onOpenProject(target.project);
        case "document":
          return openReaderById(target.id);
        case "chat":
          return onOpenChat(target.id);
        case "person":
          return onOpenPerson(target.uid);
        case "mail":
          return onOpenMail(target.id);
        case "mails":
          return onOpenMail(target.list);
        case "thing":
          return onOpenMod(`mod:${target.mod}`);
        case "place": {
          const place = readPlace(target.at);
          return place ? onOpenPlace(place) : showLinkFailure(say("This PM has no such page."));
        }
        case "online":
          return openLink(target.url);
        case "public":
          // GitHub sends a pull request's number on from here.
          return openLink(`${PUBLIC_LIST}/${target.number}`);
      }
      try {
        if (target.kind === "event") {
          const event = await calendarEvent(target.id);
          return event ? onOpenEvent(event) : showLinkFailure(GONE);
        }
        const found = (await listTasks()).find((t) => t.id === target.id);
        return found ? setTask(found) : showLinkFailure(GONE);
      } catch {
        showLinkFailure(say("PM couldn't open that."));
      }
    },
    [openReaderById],
  );

  useTargetOpener(
    useCallback(
      (href: string) => {
        const target = readTarget(href);
        if (target) void open(target);
      },
      [open],
    ),
  );

  const nonce = asked?.nonce;
  useEffect(() => {
    if (asked) void open(asked.target);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each time it is asked
  }, [nonce]);

  return <TaskEditor open={task !== null} task={task} onClose={() => setTask(null)} />;
}
