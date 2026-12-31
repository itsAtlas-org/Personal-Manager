// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A contacts account's three switches that can send something, for Google and Apple alike (for Outlook, which PM only reads, just Sync and its categories): sending
// itself, Sync (On or Paused) and keeping lists in sync. Turning one on with changes waiting asks first,
// naming the account and the counts (E21, I-16). The one difference is how sending first goes on:
// Google's own consent screen is its question, while Apple asks nothing, so PM does.

import { useState } from "react";
import {
  askContactsSendingConsent,
  chooseContactsLists,
  pauseContactsSending,
  pauseContactsSyncing,
  switchIcloudContactsSending,
} from "../lib/ipc";
import { providerName, type LinkedProvider } from "../lib/contactsProvider";
import { NOT_NOW_WORDS, turnOnSendingWords, waitingWords } from "../lib/contactsWords";
import type { ContactsAccount, ContactsListsMode } from "../lib/types";
import { useContactsWrites } from "./people/useContactsWrites";
import { Button, ConfirmDialog, Dialog } from "./ui";
import { say } from "../kit/lib/words";

/** What the question before sending holds while it is open. */
interface SendingAsk {
  email: string;
  words: string;
  /** Some changes wait, rather than only the switch being turned on. */
  waiting: boolean;
  /** Turning it back on after a pause needs no sign-in; the first time asks Google. */
  paused: boolean;
}

/** The same question where "Not now" is an answer of its own: what is being turned on goes on either
 *  way, and sending waits. */
interface ResumeAsk {
  email: string;
  words: string;
  what: keyof typeof NOT_NOW_WORDS;
}

export function useContactsAsks({
  provider,
  run,
  setNote,
  setError,
  reload,
  reloadSettling,
}: {
  provider: LinkedProvider;
  /** The block's own busy latch, which also clears its note. */
  run: (label: string, fn: () => Promise<void>) => unknown;
  setNote: (note: string | null) => void;
  setError: (error: string) => void;
  reload: () => void;
  reloadSettling: () => void;
}) {
  const writes = useContactsWrites();
  const [asking, setAsking] = useState<SendingAsk | null>(null);
  // Sync being turned back on, or lists kept in sync again, with changes that would then be sent.
  const [resuming, setResuming] = useState<ResumeAsk | null>(null);
  const apple = provider === "icloud";
  const helpId = apple ? "settings-apple-writing" : "settings-contacts-writing";

  // Turning sending on. Google's consent the first time (or when it must be asked again), PM's alone
  // after a pause. Leaving the "edit" box unticked keeps the account read-only, and that is said.
  // Apple's is PM's own switch either way.
  const sendOn = (email: string, paused: boolean) =>
    run(`sending:${email}`, async () => {
      const now = say("PM sends your changes to {email} now.", { email });
      if (apple) {
        await switchIcloudContactsSending(email, true);
        setNote(now);
      } else if (paused) {
        await pauseContactsSending(email, false);
      } else {
        const out = await askContactsSendingConsent(email);
        setNote(
          out.sending === "on"
            ? now
            : say(
                "Google didn't give PM permission to change contacts (that box was left unticked), so {email} stays read-only.",
                { email },
              ),
        );
      }
      reload();
    });

  const sendOff = (email: string) =>
    run(`sending:${email}`, async () => {
      if (apple) await switchIcloudContactsSending(email, false);
      else await pauseContactsSending(email, true);
      reload();
    });

  /** What would be sent if `email` were turned on now, in words; `false` when PM couldn't count. */
  async function waits(email: string, listsKept?: boolean): Promise<string | null | false> {
    try {
      const counts = await (listsKept === undefined
        ? writes.waiting(provider, email)
        : writes.waiting(provider, email, listsKept));
      return waitingWords(email, counts, provider);
    } catch (e) {
      setError(String(e));
      return false;
    }
  }

  /** The switch was turned on: with changes waiting it asks first, naming the account and counts.
   *  Apple's first time asks even with nothing waiting. */
  async function turnOn(a: ContactsAccount, paused: boolean) {
    setNote(null);
    const words = await waits(a.email);
    if (words === false) return;
    if (words === null && !(apple && a.sending === "off")) {
      void sendOn(a.email, paused);
      return;
    }
    setAsking({
      email: a.email,
      words: words ?? turnOnSendingWords(a.email),
      waiting: words !== null,
      paused,
    });
  }

  const pause = (email: string) =>
    run(`pause:${email}`, async () => {
      await pauseContactsSyncing(provider, email, true);
      reload();
    });

  const resume = (email: string, holdSending: boolean) =>
    run(`pause:${email}`, async () => {
      await pauseContactsSyncing(provider, email, false, holdSending);
      reloadSettling();
    });

  const chooseLists = (email: string, mode: ContactsListsMode, holdSending = false) =>
    run(`lists:${email}`, async () => {
      await chooseContactsLists(provider, email, mode, holdSending);
      reloadSettling();
    });

  const goOn = (what: ResumeAsk["what"], email: string, holdSending: boolean) =>
    what === "sync" ? resume(email, holdSending) : chooseLists(email, "keep", holdSending);

  /** Sync turned back on, or lists kept in sync again: with sending on and changes that would go, it
   *  asks first. */
  async function askThenGoOn(what: ResumeAsk["what"], a: ContactsAccount) {
    setNote(null);
    const words = a.sending === "on" ? await waits(a.email, what === "lists") : null;
    if (words === false) return;
    if (words === null) {
      void goOn(what, a.email, false);
      return;
    }
    setResuming({ email: a.email, words, what });
  }

  const dialogs = (
    <>
      {/* Not now is an answer of its own (Sync on or lists kept, sending Paused); Escape leaves it all
          as it was. */}
      <Dialog
        open={resuming !== null}
        title={say("Send your waiting changes?")}
        widthClassName="max-w-md"
        helpId={helpId}
        onClose={() => setResuming(null)}
        footer={
          <>
            <Button
              variant="tertiary"
              data-autofocus
              onClick={() => {
                const ask = resuming;
                setResuming(null);
                if (ask) void goOn(ask.what, ask.email, true);
              }}
            >
              {say("Not now")}
            </Button>
            <Button
              onClick={() => {
                const ask = resuming;
                setResuming(null);
                if (ask) void goOn(ask.what, ask.email, false);
              }}
            >
              {say("Send them now")}
            </Button>
          </>
        }
      >
        <p className="mt-2 text-sm leading-relaxed text-ink3">
          {resuming && `${resuming.words} ${NOT_NOW_WORDS[resuming.what]}`}
        </p>
      </Dialog>
      <ConfirmDialog
        open={asking !== null}
        title={
          asking && !asking.waiting
            ? say("Send your changes to {provider}?", { provider: providerName(provider) })
            : say("Send your waiting changes?")
        }
        confirmLabel={asking && !asking.waiting ? say("Turn on") : say("Send them now")}
        initialFocus="cancel"
        helpId={helpId}
        onConfirm={() => {
          const ask = asking;
          setAsking(null);
          if (ask) void sendOn(ask.email, ask.paused);
        }}
        onClose={() => setAsking(null)}
      >
        {asking?.words}
      </ConfirmDialog>
    </>
  );

  return {
    /** The Sync switch: `true` to pause. */
    setPaused: (a: ContactsAccount, paused: boolean) =>
      void (paused ? pause(a.email) : askThenGoOn("sync", a)),
    /** Keeping lists in sync again sends the label changes made meanwhile. (Not from a paused
     *  account: turning its Sync on asks about everything that waits by then.) */
    listsChosen: (a: ContactsAccount, mode: ContactsListsMode) =>
      void (mode === "keep" && a.mode === "live" && !a.paused_since
        ? askThenGoOn("lists", a)
        : chooseLists(a.email, mode)),
    turnOn: (a: ContactsAccount, paused: boolean) => void turnOn(a, paused),
    sendOff: (email: string) => void sendOff(email),
    dialogs,
  };
}
