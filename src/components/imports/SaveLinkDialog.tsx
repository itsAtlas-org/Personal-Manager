// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Documents' "Save a link…": a video, a post or an article from the web becomes a document. PM asks the site
// what the link is once, when the button is pressed, and the person reads what it found, adds to it and saves.
// What a site doesn't tell a program (a video's transcript, all of Instagram) is theirs to paste.

import { useEffect, useRef, useState, type ReactNode } from "react";

import { readLink, saveLink } from "../../lib/ipc";
import { errorWords } from "../../lib/people";
import type { LinkTrouble, ReadLink, SavedLink } from "../../lib/types";
import { say } from "../../kit/lib/words";
import { Button, Callout, Dialog, Field, Input, Textarea } from "../ui";

type Step =
  | { kind: "asking"; looking: boolean }
  | { kind: "found"; link: ReadLink; saving: boolean }
  | { kind: "done"; saved: SavedLink };

export function SaveLinkDialog({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  /** Open a document in the reader. This window is closed then. */
  onOpen: (id: number) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "asking", looking: false });
  const [typed, setTyped] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  async function look() {
    if (typed.trim() === "" || (step.kind === "asking" && step.looking)) return;
    setWrong(null);
    setStep({ kind: "asking", looking: true });
    try {
      const link = await readLink(typed);
      if (gone.current) return;
      setTitle(link.title ?? "");
      setText(link.text ?? "");
      setStep({ kind: "found", link, saving: false });
    } catch (err) {
      if (gone.current) return;
      setWrong(errorWords(err, say("PM couldn't look at that link.")));
      setStep({ kind: "asking", looking: false });
    }
  }

  async function save(link: ReadLink) {
    setWrong(null);
    setStep({ kind: "found", link, saving: true });
    try {
      const saved = await saveLink({
        url: link.url,
        title,
        by: link.by ?? "",
        note,
        text,
        from: "paste",
      });
      if (!gone.current) setStep({ kind: "done", saved });
    } catch (err) {
      if (gone.current) return;
      setWrong(errorWords(err, say("PM couldn't save that link.")));
      setStep({ kind: "found", link, saving: false });
    }
  }

  function another() {
    setTyped("");
    setNote("");
    setWrong(null);
    setStep({ kind: "asking", looking: false });
  }

  function open(id: number) {
    onClose();
    onOpen(id);
  }

  const saving = step.kind === "found" && step.saving;
  let footer: ReactNode;
  if (step.kind === "done")
    footer = (
      <>
        <Button variant="tertiary" onClick={another}>
          {say("Save another")}
        </Button>
        <Button onClick={() => open(step.saved.document_id)}>{say("Open it")}</Button>
        <Button variant="primary" onClick={onClose}>
          {say("Done")}
        </Button>
      </>
    );
  else
    footer = (
      <>
        <Button variant="tertiary" onClick={onClose} disabled={saving}>
          {say("Cancel")}
        </Button>
        {step.kind === "asking" ? (
          <Button
            variant="primary"
            disabled={step.looking || typed.trim() === ""}
            onClick={() => void look()}
          >
            {step.looking ? say("Looking…") : say("Look at the link")}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={saving || (step.link.saved !== null && note.trim() === "")}
            onClick={() => void save(step.link)}
          >
            {saving ? say("Saving…") : step.link.saved ? say("Add the note") : say("Save")}
          </Button>
        )}
      </>
    );

  return (
    <Dialog
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      closeDisabled={saving}
      title={say("Save a link")}
      helpId="documents-link"
      widthClassName="max-w-xl"
      footer={footer}
    >
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-ink2">
        {wrong !== null && <Callout tone="danger">{wrong}</Callout>}
        {step.kind === "asking" && (
          <Field
            label={say("Link")}
            description={say("PM asks the site once what the link is, and sends it nothing else.")}
          >
            {(a11y) => (
              <Input
                {...a11y}
                autoFocus
                type="text"
                inputMode="url"
                spellCheck={false}
                value={typed}
                readOnly={step.looking}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void look();
                }}
              />
            )}
          </Field>
        )}
        {step.kind === "found" && (
          <>
            <p className="break-words [overflow-wrap:anywhere]">
              {step.link.by !== null && (
                <span className="block font-semibold text-ink">{step.link.by}</span>
              )}
              <span className="text-xs text-ink3">{step.link.url}</span>
            </p>
            {step.link.saved !== null ? (
              <Callout tone="info">
                <p>
                  {say("You saved this link already, as “{title}”. You can add a note to it.", {
                    title: step.link.saved.title,
                  })}
                </p>
                <Button
                  size="sm"
                  className="mt-2"
                  disabled={saving}
                  onClick={() => step.link.saved && open(step.link.saved.document_id)}
                >
                  {say("Open it")}
                </Button>
              </Callout>
            ) : (
              <>
                {step.link.trouble !== null && (
                  <Callout tone="info">{TROUBLE[step.link.trouble]}</Callout>
                )}
                <Field label={say("Title")}>
                  {(a11y) => (
                    <Input
                      {...a11y}
                      autoFocus={title === ""}
                      maxLength={200}
                      value={title}
                      readOnly={saving}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  )}
                </Field>
              </>
            )}
            <Field label={say("Your note")}>
              {(a11y) => (
                <Textarea
                  {...a11y}
                  rows={3}
                  maxLength={10000}
                  value={note}
                  readOnly={saving}
                  onChange={(e) => setNote(e.target.value)}
                />
              )}
            </Field>
            {step.link.saved === null && (
              <Field label={say("What it says")} description={about(step.link)}>
                {(a11y) => (
                  <Textarea
                    {...a11y}
                    rows={7}
                    value={text}
                    readOnly={saving}
                    onChange={(e) => setText(e.target.value)}
                  />
                )}
              </Field>
            )}
          </>
        )}
        {step.kind === "done" && (
          <p role="status">
            {step.saved.done === "saved" &&
              say("“{title}” is saved. It is in Documents, under To review.", {
                title: step.saved.title,
              })}
            {step.saved.done === "note_added" &&
              say("Your note is at the end of “{title}”.", { title: step.saved.title })}
            {step.saved.done === "already_there" &&
              say("“{title}” was saved before, so nothing has changed.", {
                title: step.saved.title,
              })}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** What the person may do about the words, which depends on what the site lets PM read. */
function about(link: ReadLink): string {
  if (link.site === "youtube")
    return say(
      "YouTube doesn't let PM read more than the title and the channel. Paste the description or the transcript here, and you can search for it in PM.",
    );
  if (link.site === "instagram" || link.site === "closed")
    return say(
      "This site doesn't let PM read anything, so PM didn't ask it. Paste the caption here, and you can search for it in PM.",
    );
  if (link.text !== null) return say("PM read this from the page. Take out what you don't need.");
  return say("Paste what you want to find again here.");
}

const TROUBLE: Record<LinkTrouble, string> = {
  unreachable: say("The site didn't answer. You can still save the link and type a title."),
  not_there: say(
    "The site says there is nothing at this link, or it is private. You can still save it.",
  ),
  refused: say("The site didn't let PM in. You can still save the link and type a title."),
  not_a_page: say("This link goes to a file, not a page. You can still save the link."),
};
