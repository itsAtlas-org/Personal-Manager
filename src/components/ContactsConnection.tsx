// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Google > Contacts (Contacts PR B, spec 7.2 and 9.4), between Calendar and
// Drive. Per linked account: the Sync switch (On or Paused), how it is used (Copy once, or Keep in
// sync), what it does with its lists, whether PM may send its changes to Google, a status line that is
// never folded, and an account menu (Copy again, Remove…). A new account is linked in the mode chosen
// beside the button.
//
// Two rules shape it. Sending is the user's own choice and says what it does: the consent note sits
// unfolded beside the switch, and turning it on while changes wait asks first with the account and the
// counts (E21, I-16). And nothing here touches a person: every action changes how PM talks to Google
// or what PM remembers of the links, never a person's details. The sign-in and its tokens live in the
// backend; this component sees the account's address, its mode and what the sync last did.

import { useState, type Ref } from "react";
import {
  askContactsSendingConsent,
  chooseContactsLists,
  forgetContactsLinks,
  linkGoogleContacts,
  pauseContactsSending,
  pauseContactsSyncing,
  stopContactsSyncing,
  switchContactsToCopyOnce,
  syncContactsNow,
} from "../lib/ipc";
import { canSend, providerCompany } from "../lib/contactsProvider";
import {
  APPLE_LIVE_NEEDS_PASSWORD,
  changesWords,
  CONSENT_NOTE,
  CONTACTS_BLURB,
  LIVE_SIGNS_IN_AGAIN,
  MODE_WORDS,
  modeWords,
  needsReconnect,
  NOT_NOW_WORDS,
  notSyncingWords,
  RECONNECT_TURNED_SENDING_OFF,
  SENDING_WAITS,
  SENDING_WORDS,
  statusLine,
  SYNC_WORDS,
  waitingWords,
} from "../lib/contactsWords";
import { contactsApiDisabled } from "../lib/contactsApiDisabled";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import type {
  ContactsAccount,
  ContactsListsMode,
  ContactsMode,
  ContactsSyncStatus,
} from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { ContactsListsChoice } from "./ContactsListsChoice";
import { ContactsRemoveDialog } from "./ContactsRemoveDialog";
import {
  Button,
  Callout,
  ConfirmDialog,
  Dialog,
  Popover,
  RadioChoice,
  SectionInfo,
  Skeleton,
  Toggle,
} from "./ui";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { statusOf as statusIn, useContactsState } from "./people/useContactsState";
import { useContactsWrites } from "./people/useContactsWrites";
import { CONNECTOR_ANCHORS } from "./settings/registry";

/** What the "send them now?" question holds while it is open. */
interface WaitingAsk {
  email: string;
  words: string;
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

export function ContactsConnection({
  configured,
  refreshSignal = 0,
  grantOutcome = null,
  onGrantOutcome,
}: {
  /** The Google sign-in (the shared client) is set up. Without it nothing can be linked. */
  configured: boolean;
  refreshSignal?: number;
  grantOutcome?: GoogleGrantOutcome | null;
  onGrantOutcome?: (outcome: GoogleGrantOutcome | null) => void;
}) {
  const contacts = useContactsState(refreshSignal);
  const writes = useContactsWrites();
  const { busy, error, setError, run: runBusy } = useBusyRun();
  const [note, setNote] = useState<string | null>(null);
  // The mode a NEW link is made in. Copy once first: it leaves no standing access.
  const [newMode, setNewMode] = useState<ContactsMode>("once");
  const [removing, setRemoving] = useState<ContactsAccount | null>(null);
  const [asking, setAsking] = useState<WaitingAsk | null>(null);
  // Sync being turned back on, or lists kept in sync again, with changes that would then be sent: the
  // account and the question.
  const [resuming, setResuming] = useState<ResumeAsk | null>(null);
  // Which action the shown error came from: a link that failed linked nothing, an error from any
  // other action or from an account's last pass belongs to an account that is linked.
  const [errorFrom, setErrorFrom] = useState<string | null>(null);
  // The mode the sign-in now open was asked for. Copy again and Reconnect wait on the same sign-in
  // as a switch to Keep in sync, and only the switch may say so under that choice.
  const [linkingMode, setLinkingMode] = useState<ContactsMode | null>(null);

  const { loaded } = contacts;
  // The one read covers every provider: this block is Google's, and Apple's is its own group.
  const accounts = contacts.accounts.filter((a) => a.provider === "google");
  const statuses = contacts.statuses.filter((s) => s.provider === "google");
  const statusOf = (a: ContactsAccount) => statusIn(statuses, a);

  // Each action starts with a clean note line (the shared latch already clears the error).
  function run(label: string, fn: () => Promise<void>) {
    setNote(null);
    setErrorFrom(label);
    onGrantOutcome?.(null);
    return runBusy(label, fn);
  }

  // Link (or reconnect, copy again, switch to Keep in sync): Google's consent opens in the browser.
  // The first read runs in the background; the status line fills in as it lands.
  const link = (mode: ContactsMode, email?: string) => {
    setLinkingMode(mode);
    return run(`link:${email ?? "new"}`, async () => {
      const out = await linkGoogleContacts(mode, email);
      setNote(
        out.sending_turned_off
          ? RECONNECT_TURNED_SENDING_OFF
          : `Linked ${out.account.email}. PM is reading its contacts now.`,
      );
      contacts.reloadSettling();
    });
  };

  const switchToCopyOnce = (email: string) =>
    run(`mode:${email}`, async () => {
      const out = await switchContactsToCopyOnce(email);
      onGrantOutcome?.({
        service: "contacts",
        email,
        keptFor: out.kept_for,
        contactsWrite: out.contacts_write,
      });
      contacts.reload();
    });

  const stop = (email: string) =>
    run(`stop:${email}`, async () => {
      const out = await stopContactsSyncing(email);
      onGrantOutcome?.({
        service: "contacts",
        email,
        keptFor: out.kept_for,
        contactsWrite: out.contacts_write,
      });
      contacts.reload();
    });

  const forget = (email: string) =>
    run(`forget:${email}`, async () => {
      const out = await forgetContactsLinks(email);
      onGrantOutcome?.({
        service: "contacts",
        email,
        keptFor: out.disconnect.kept_for,
        contactsWrite: out.disconnect.contacts_write,
      });
      // `forgotten.people` counts link rows (a person can hold several, and a deleted contact's
      // tombstone is one too), so it is said as links, never as a number of people.
      setNote(
        `PM forgot ${out.forgotten.people} ${
          out.forgotten.people === 1 ? "link" : "links"
        } to Google contacts for ${email}. Nobody was deleted.`,
      );
      contacts.reload();
    });

  const syncNow = (email: string) =>
    run(`sync:${email}`, async () => {
      await syncContactsNow(email);
      contacts.reloadSettling();
    });

  const pause = (email: string) =>
    run(`pause:${email}`, async () => {
      await pauseContactsSyncing("google", email, true);
      contacts.reload();
    });

  const resume = (email: string, holdSending: boolean) =>
    run(`pause:${email}`, async () => {
      await pauseContactsSyncing("google", email, false, holdSending);
      contacts.reloadSettling();
    });

  const chooseLists = (email: string, mode: ContactsListsMode, holdSending = false) =>
    run(`lists:${email}`, async () => {
      await chooseContactsLists("google", email, mode, holdSending);
      contacts.reloadSettling();
    });

  const goOn = (what: ResumeAsk["what"], email: string, holdSending: boolean) =>
    what === "sync" ? resume(email, holdSending) : chooseLists(email, "keep", holdSending);

  /** Sync turned back on, or lists kept in sync again: with sending on and changes that would go, it
   *  asks first. */
  async function askThenGoOn(what: ResumeAsk["what"], a: ContactsAccount) {
    setNote(null);
    let words: string | null = null;
    if (a.sending === "on") {
      try {
        words = waitingWords(a.email, await writes.waiting(a.email, what === "lists"));
      } catch (e) {
        setError(String(e));
        return;
      }
    }
    if (words === null) {
      void goOn(what, a.email, false);
      return;
    }
    setResuming({ email: a.email, words, what });
  }

  /** Keeping lists in sync again sends the label changes made meanwhile. (Not from a paused account:
   *  turning its Sync on asks about everything that waits by then.) */
  const listsChosen = (a: ContactsAccount, mode: ContactsListsMode) =>
    mode === "keep" && a.mode === "live" && !a.paused_since
      ? askThenGoOn("lists", a)
      : chooseLists(a.email, mode);

  // Turning sending on: Google's consent the first time (or when it must be asked again), PM's alone
  // after a pause. Leaving the "edit" box unticked keeps the account read-only, and that is said.
  const sendOn = (email: string, paused: boolean) =>
    run(`sending:${email}`, async () => {
      if (paused) {
        await pauseContactsSending(email, false);
      } else {
        const out = await askContactsSendingConsent(email);
        setNote(
          out.sending === "on"
            ? `PM sends your changes to ${email} now.`
            : `Google didn't give PM permission to change contacts (that box was left unticked), so ${email} stays read-only.`,
        );
      }
      contacts.reload();
    });

  const sendOff = (email: string) =>
    run(`sending:${email}`, async () => {
      await pauseContactsSending(email, true);
      contacts.reload();
    });

  /** The switch was turned on: with changes waiting it asks first, naming the account and counts. */
  async function turnOn(email: string, paused: boolean) {
    setNote(null);
    let words: string | null;
    try {
      words = waitingWords(email, await writes.waiting(email));
    } catch (e) {
      setError(String(e));
      return;
    }
    if (words === null) {
      void sendOn(email, paused);
      return;
    }
    setAsking({ email, words, paused });
  }

  // The People API switched off in the user's Cloud project shows up in an action's error or in an
  // account's last pass; either way the answer is the same enable link.
  const fromAction = contactsApiDisabled(error);
  const apiDisabled =
    fromAction ?? statuses.map((s) => contactsApiDisabled(s.error)).find((d) => d !== null) ?? null;
  // A link learns which account signed in from Google's sign-in service, not the People API, so a
  // closed API now shows up in the first pass, after the link. Should a link's own error ever carry
  // it, nothing was saved: the words must not say the account is linked.
  const linkFailed = fromAction !== null && errorFrom?.startsWith("link:") === true;
  const anyBusy = busy != null;

  return (
    // The anchor People's Import… lands on (through App's `openSettings`).
    <div id={CONNECTOR_ANCHORS.googleContacts} data-settings-section data-help="settings-contacts">
      <span className="text-sm font-medium text-ink">Contacts</span>
      <SectionInfo title="What does Contacts do?">
        <p>{CONTACTS_BLURB}</p>
      </SectionInfo>

      {!configured && (
        <p className="mt-2 text-xs text-ink4">
          Set up <span className="text-ink2">Google sign-in</span> above to link your contacts.
        </p>
      )}

      {configured && !loaded && (
        <div className="mt-3 flex flex-col gap-1.5">
          <Skeleton className="h-7 w-full" />
        </div>
      )}

      {accounts.length > 0 && (
        <ul className="mt-3 divide-y divide-rule rounded-[var(--radius)] border border-border">
          {accounts.map((a) => (
            <li key={`${a.provider}:${a.email}`} className="px-3 py-2">
              <AccountBlock
                account={a}
                status={statusOf(a)}
                busy={busy}
                configured={configured}
                switchingToLive={busy === `link:${a.email}` && linkingMode === "live"}
                onSwitchMode={(mode) =>
                  mode === "once" ? switchToCopyOnce(a.email) : link(mode, a.email)
                }
                onLink={(mode) => link(mode, a.email)}
                onSendOn={() => void turnOn(a.email, a.sending === "paused")}
                onAskAgain={() => void turnOn(a.email, false)}
                onSendOff={() => sendOff(a.email)}
                onSync={() => syncNow(a.email)}
                onPause={(paused) => void (paused ? pause(a.email) : askThenGoOn("sync", a))}
                onLists={(mode) => void listsChosen(a, mode)}
                onRemove={() => setRemoving(a)}
                newMode={newMode}
              />
            </li>
          ))}
        </ul>
      )}

      {configured && (
        <div className="mt-3 flex flex-col gap-1">
          <p className="px-2 text-xs text-ink4">How should PM link the next account?</p>
          <RadioChoice
            name="contacts-new-mode"
            value="once"
            current={newMode}
            onSelect={setNewMode}
            label={MODE_WORDS.once.label}
            detail={MODE_WORDS.once.detail}
            disabled={anyBusy}
          />
          <RadioChoice
            name="contacts-new-mode"
            value="live"
            current={newMode}
            onSelect={setNewMode}
            label={MODE_WORDS.live.label}
            detail={MODE_WORDS.live.detail}
            disabled={anyBusy}
          />
          <div className="mt-1">
            <Button
              variant={accounts.length === 0 ? "primary" : "secondary"}
              onClick={() => void link(newMode)}
              disabled={anyBusy}
            >
              {busy === "link:new"
                ? "Waiting for Google…"
                : accounts.length === 0
                  ? "Link a Google account"
                  : "Link another account"}
            </Button>
          </div>
        </div>
      )}

      {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
      <GoogleGrantNote outcome={grantOutcome?.service === "contacts" ? grantOutcome : null} />
      {apiDisabled ? (
        <Callout className="mt-2">
          <p>
            {linkFailed
              ? "PM couldn't link your Google account yet: the"
              : "Your Google account is linked, but the"}{" "}
            <span className="font-medium">Google People API</span> isn&apos;t turned on in your
            Google Cloud project yet.
          </p>
          <p className="mt-1">
            <a
              href={apiDisabled.enableUrl}
              target="_blank"
              rel="noreferrer"
              className="text-accent-text underline hover:brightness-110"
            >
              Turn on the Google People API
            </a>{" "}
            (with your project selected), give it a minute, then{" "}
            {linkFailed ? "link again." : "Sync now."}
          </p>
        </Callout>
      ) : (
        error && (
          <Callout as="p" className="mt-2">
            {error}
          </Callout>
        )
      )}

      {removing && (
        <ContactsRemoveDialog
          account={removing}
          helpId="settings-contacts"
          onRemove={(forgetLinks) => {
            const { email } = removing;
            setRemoving(null);
            void (forgetLinks ? forget(email) : stop(email));
          }}
          onClose={() => setRemoving(null)}
        />
      )}
      {/* Not now is an answer of its own (Sync on or lists kept, sending Paused); Escape leaves it all
          as it was. */}
      <Dialog
        open={resuming !== null}
        title="Send your waiting changes?"
        widthClassName="max-w-md"
        helpId="settings-contacts-writing"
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
              Not now
            </Button>
            <Button
              onClick={() => {
                const ask = resuming;
                setResuming(null);
                if (ask) void goOn(ask.what, ask.email, false);
              }}
            >
              Send them now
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
        title="Send your waiting changes?"
        confirmLabel="Send them now"
        initialFocus="cancel"
        helpId="settings-contacts-writing"
        onConfirm={() => {
          const ask = asking;
          setAsking(null);
          if (ask) void sendOn(ask.email, ask.paused);
        }}
        onClose={() => setAsking(null)}
      >
        {asking?.words}
      </ConfirmDialog>
    </div>
  );
}

/** One linked account of either provider: its address, its status, the Sync switch, how it is used,
 *  its lists, whether PM sends for it (Google only) and its menu. */
export function AccountBlock({
  account: a,
  status,
  busy,
  configured,
  switchingToLive,
  newMode,
  onSwitchMode,
  onLink,
  onSendOn,
  onAskAgain,
  onSendOff,
  onSync,
  onPause,
  onLists,
  onRemove,
  menuRef,
  title,
  passwordHeld = false,
}: {
  /** Shown in place of the address, where the block around this one already names the account
   *  (Apple's, which holds Calendar too). */
  title?: string;
  /** Apple's copied account whose password PM kept for the calendars: Keep in sync asks for none. */
  passwordHeld?: boolean;
  account: ContactsAccount;
  status: ContactsSyncStatus | undefined;
  busy: string | null;
  configured: boolean;
  /** Google's sign-in is open because Keep in sync was chosen for this account (never Apple). */
  switchingToLive: boolean;
  newMode: ContactsMode;
  onSwitchMode: (mode: ContactsMode) => void;
  onLink: (mode: ContactsMode) => void;
  onSendOn: () => void;
  onAskAgain: () => void;
  onSendOff: () => void;
  onSync: () => void;
  /** The Sync switch: `true` to pause. */
  onPause: (paused: boolean) => void;
  onLists: (mode: ContactsListsMode) => void;
  onRemove: () => void;
  /** The account menu's "…" button, for a page that hands focus back to it. */
  menuRef?: Ref<HTMLButtonElement>;
}) {
  const anyBusy = busy != null;
  const reconnect = needsReconnect(a, status);
  const line = statusLine(a, status);
  const changes = status?.changes_to_check ?? 0;
  const live = a.mode === "live";
  const labelId = `contacts-send-${a.email}`;
  const sending = a.sending;
  const apple = a.provider === "icloud";
  const words = modeWords(a.provider);
  const waitingFor = `Waiting for ${providerCompany(a.provider)}…`;
  // The two providers' rows at one address must not share a radio group.
  const radios = `contacts-mode-${apple ? "icloud-" : ""}${a.email}`;
  const paused = a.paused_since !== null;
  const syncId = `contacts-sync-${a.provider}-${a.email}`;
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className={`min-w-0 truncate text-sm ${title ? "text-ink2" : "text-ink"}`}>
          {title ?? a.email}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {reconnect && (
            <Button
              size="sm"
              variant="secondary"
              disabled={anyBusy || !configured}
              onClick={() => onLink(a.mode ?? newMode)}
            >
              {busy === `link:${a.email}` ? waitingFor : "Reconnect"}
            </Button>
          )}
          {live && !reconnect && !paused && (
            <Button size="sm" variant="secondary" disabled={anyBusy} onClick={onSync}>
              {busy === `sync:${a.email}` || status?.syncing ? "Syncing…" : "Sync now"}
            </Button>
          )}
          <Popover
            ariaLabel={`Actions for ${a.email}`}
            trigger={({ open, toggle }) => (
              <Button
                ref={menuRef}
                variant="tertiary"
                size="sm"
                aria-haspopup="true"
                aria-expanded={open}
                aria-label={`Actions for ${a.email}`}
                disabled={anyBusy}
                onClick={toggle}
              >
                …
              </Button>
            )}
            panelClassName="min-w-[14rem] p-2"
          >
            {({ close }) => (
              <div className="flex flex-col gap-1">
                {a.mode === "once" && (
                  <Button
                    variant="tertiary"
                    size="xs"
                    className="justify-start"
                    onClick={() => {
                      close();
                      onLink("once");
                    }}
                  >
                    Copy again
                  </Button>
                )}
                <Button
                  variant="tertiary"
                  size="xs"
                  className="justify-start hover:text-st-due"
                  onClick={() => {
                    close();
                    onRemove();
                  }}
                >
                  Remove…
                </Button>
              </div>
            )}
          </Popover>
        </div>
      </div>

      {/* Status lines are never folded: a sign-out or an offline account must be seen. */}
      {line && (
        <p
          data-help={reconnect && !apple ? "connectors-google-multiaccount" : undefined}
          className={`mt-1 text-xs ${reconnect ? "text-st-due" : "text-ink3"}`}
        >
          {line}
        </p>
      )}
      {changes > 0 && <p className="mt-0.5 text-xs text-ink3">{changesWords(changes)}</p>}
      {a.mode === null && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-xs text-ink3">{notSyncingWords(a)}</p>
          <Button
            size="sm"
            variant="secondary"
            disabled={anyBusy || !configured}
            onClick={() => onLink(newMode)}
          >
            Link again
          </Button>
        </div>
      )}

      {live && (
        <div className="mt-2 flex items-center justify-between gap-3">
          <span id={syncId} className="text-sm text-ink2">
            Sync
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <span className="text-xs text-ink3">{paused ? SYNC_WORDS.paused : SYNC_WORDS.on}</span>
            <Toggle
              checked={!paused}
              aria-labelledby={syncId}
              disabled={anyBusy || reconnect}
              onChange={(next) => onPause(!next)}
            />
          </span>
        </div>
      )}

      {a.mode !== null && (
        <div className="mt-1.5 flex flex-col">
          <RadioChoice
            name={radios}
            value="once"
            current={a.mode}
            onSelect={onSwitchMode}
            label={words.once.label}
            detail={words.once.detail}
            disabled={anyBusy || (reconnect && a.mode === "live")}
          />
          <RadioChoice
            name={radios}
            value="live"
            current={a.mode}
            onSelect={onSwitchMode}
            label={words.live.label}
            detail={words.live.detail}
            // Only where the choice can be made: without Google sign-in set up it is disabled.
            note={
              a.mode === "once" && configured
                ? switchingToLive
                  ? waitingFor
                  : apple
                    ? passwordHeld
                      ? undefined
                      : APPLE_LIVE_NEEDS_PASSWORD
                    : LIVE_SIGNS_IN_AGAIN
                : undefined
            }
            disabled={anyBusy || !configured}
          />
        </div>
      )}

      {a.mode !== null && <ContactsListsChoice account={a} busy={anyBusy} onChoose={onLists} />}

      {live && a.signed_in && canSend(a.provider) && (
        <div className="mt-2 flex flex-col gap-1.5" data-help="settings-contacts-writing">
          <div className="flex items-center justify-between gap-3">
            <span id={labelId} className="text-sm text-ink2">
              Send my PM changes to Google
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-ink3">{SENDING_WORDS[sending]}</span>
              <Toggle
                checked={sending === "on" || sending === "needs_consent"}
                aria-labelledby={labelId}
                disabled={anyBusy || reconnect || paused}
                onChange={(next) => (next ? onSendOn() : onSendOff())}
              />
            </span>
          </div>
          {paused && <p className="text-xs text-ink3">{SENDING_WAITS}</p>}
          {sending === "needs_consent" && !paused && (
            <div>
              <Button size="sm" variant="secondary" disabled={anyBusy} onClick={onAskAgain}>
                {busy === `sending:${a.email}` ? "Waiting for Google…" : "Ask Google again…"}
              </Button>
            </div>
          )}
          {/* Beside the switch, never folded: it is what turning it on lets PM do. */}
          <p className="text-xs text-ink4">{CONSENT_NOTE}</p>
        </div>
      )}
    </div>
  );
}
