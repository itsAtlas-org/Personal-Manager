// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Somebody's notes in the person editor: the document editor's page with the few buttons a note needs
// (#1725). Loaded only when a person is edited. What is typed goes to the form with every key; the form's
// Save stores it.

import { useCallback, useRef, useState, useSyncExternalStore } from "react";

import {
  closeLinkPanel,
  COMMANDS,
  formatState,
  linkTarget,
  openLinkPanel,
  removeLink,
  setColour,
  setLink,
  type FormatKey,
} from "../../lib/docEditor/editing";
import { NotesSession, type WrittenNotes } from "../../lib/personNotes";
import type { NoteBlock } from "../../lib/types";
import { LinkPanel } from "../calendar/edit/LinkPanel";
import { EditorToolbar, type ToolbarHandle, type ToolbarKey } from "../docEditor/EditorToolbar";
import { RichDocEditor, type RichDocHandle } from "../docEditor/RichDocEditor";
import { openToolbarMenu } from "../docEditor/toolbarMenus";
import { VisuallyHidden } from "../ui";
import { say } from "../../kit/lib/words";

interface Props {
  notes: string;
  blocks: readonly NoteBlock[];
  autoFocus: boolean;
  onChange: (now: WrittenNotes) => void;
}

/** Reads `notes` once: give it another `key` to show others. */
export function NotesEditor({ notes, blocks, autoFocus, onChange }: Props) {
  const [session] = useState(() => new NotesSession(notes, blocks, onChange));
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const editor = useRef<RichDocHandle>(null);
  const toolbar = useRef<ToolbarHandle>(null);
  /** As in the document editor: counted, so the same words twice are said twice. */
  const [said, setSaid] = useState({ text: "", n: 0 });
  const saying = useCallback((text: string) => setSaid(({ n }) => ({ text, n: n + 1 })), []);
  const link = linkTarget(state);
  const now = formatState(state);

  function press(key: ToolbarKey, button: HTMLElement) {
    if (key === "link") editor.current?.run(link ? closeLinkPanel : openLinkPanel);
    else if (key === "highlight") {
      openToolbarMenu(key, button, now, {
        format: (what) => editor.current?.run(COMMANDS[what]),
        colour: (which, colour) => editor.current?.run(setColour(which, colour)),
      });
    } else editor.current?.run(COMMANDS[key as FormatKey]);
  }

  return (
    <div className="rounded-[var(--radius-sm)] border border-ink4 bg-surface focus-within:border-accent-text">
      <div className="border-b border-border px-2 py-1">
        <EditorToolbar
          ref={toolbar}
          set="note"
          pictures={false}
          now={now}
          linking={link != null}
          finding={false}
          onPress={press}
          onTable={() => {}}
          onLeave={() => editor.current?.focus()}
        />
      </div>
      <div className="pm-notes max-h-80 overflow-auto">
        <RichDocEditor
          ref={editor}
          session={session}
          label={say("Notes")}
          autoFocus={autoFocus}
          onToolbar={() => toolbar.current?.focus()}
          onLink={() => editor.current?.run(openLinkPanel)}
          onSay={saying}
        />
      </div>
      {link && (
        <div className="border-t border-border px-3 py-2">
          <LinkPanel
            key={link.n}
            text={link.text}
            href={(link.old?.attrs.href as string | undefined) ?? ""}
            editing={link.old != null}
            keep={(href) => href}
            onApply={(words, href) => editor.current?.run(setLink(words, href))}
            onRemove={() => editor.current?.run(removeLink)}
            onCancel={() => editor.current?.run(closeLinkPanel)}
          />
        </div>
      )}
      <VisuallyHidden aria-live="polite">
        <span key={said.n}>{said.text}</span>
      </VisuallyHidden>
    </div>
  );
}
