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
  forgetContactsLinks,
  linkGoogleContacts,
  stopContactsSyncing,
  switchContactsToCopyOnce,
} from "../lib/ipc";
import { canSendTo, providerCompany } from "../lib/contactsProvider";
import {
  APPLE_LIVE_NEEDS_PASSWORD,
  changesWords,
  consentNote,
  CONTACTS_BLURB,
  contactsWaiting,
  MODE_SHORT,
  GOOGLE_WILL_ASK,
  consentShort,
  modeWords,
  needsReconnect,
  notSyncingWords,
  RECONNECT_TURNED_SENDING_OFF,
  SENDING_WAITS,
  SENDING_WORDS,
  sendSwitchWords,
  signsInAgainWords,
  statusLine,
  SYNC_WORDS,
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
import { useSyncEnd } from "../lib/syncQueue";
import { ContactsListsChoice } from "./ContactsListsChoice";
import { ContactsRemoveDialog } from "./ContactsRemoveDialog";
import { SyncButton } from "./connectors/SyncButton";
import { contactsSync, contactsTile } from "./connectors/tiles";
import { useOnBoard } from "./connectors/board";
import {
  AddByBrowser,
  ServiceParts,
  SignInFirst,
  type AccountPart,
} from "./connectors/ServiceParts";
import { Button, Callout, Explain, Popover, RadioChoice, Toggle } from "./ui";
import { newest, useConnectorSummary } from "./connectorSummary";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { statusOf as statusIn, useContactsState } from "./people/useContactsState";
import { useContactsAsks } from "./useContactsAsks";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { say, sayCount, sayWith } from "../kit/lib/words";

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
  const onBoard = useOnBoard();
  const { busy, error, setError, run: runBusy } = useBusyRun();
  const [note, setNote] = useState<string | null>(null);
  // The mode a NEW link is made in. Copy once first: it leaves no standing access.
  const [newMode, setNewMode] = useState<ContactsMode>("once");
  const [removing, setRemoving] = useState<ContactsAccount | null>(null);
  // Which action the shown error came from: a link that failed linked nothing, an error from any
  // other action or from an account's last pass belongs to an account that is linked.
  const [errorFrom, setErrorFrom] = useState<string | null>(null);
  // The mode the sign-in now open was asked for. Copy again and Reconnect wait on the same sign-in
  // as a switch to Keep in sync, and only the switch may say so under that choice.
  const [linkingMode, setLinkingMode] = useState<ContactsMode | null>(null);

  const { loaded } = contacts;
  // The one read covers every provider: this block is Google's; Apple's and Outlook's have their own.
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
      const out = await (email === undefined
        ? linkGoogleContacts(mode, undefined, undefined, undefined, true)
        : linkGoogleContacts(mode, email));
      setNote(
        out.sending_turned_off
          ? RECONNECT_TURNED_SENDING_OFF
          : say("Linked {email}. PM is reading its contacts now.", { email: out.account.email }),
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
        sayCount(
          out.forgotten.people,
          "PM forgot {n} link to Google contacts for {email}. Nobody was deleted.",
          "PM forgot {n} links to Google contacts for {email}. Nobody was deleted.",
          { email },
        ),
      );
      contacts.reload();
    });

  useSyncEnd("google-contacts", contacts.reloadSettling);

  const asks = useContactsAsks({
    provider: "google",
    run,
    setNote,
    setError,
    reload: contacts.reload,
    reloadSettling: contacts.reloadSettling,
  });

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

  const linked = accounts.filter((a) => a.mode !== null);
  // `linked` only from here: an account kept for its person links alone is not connected.
  useConnectorSummary(
    "google-contacts",
    !loaded && !error
      ? null
      : {
          names: linked.map((a) => a.email),
          attention:
            [
              accounts.some((a) => needsReconnect(a, statusOf(a)))
                ? say("Contacts needs you to reconnect")
                : null,
              apiDisabled || error || statuses.some((s) => s.error)
                ? say("Contacts has an error")
                : null,
              ...contactsWaiting(linked, statuses),
            ]
              .filter(Boolean)
              .join(". ") || null,
          lastSync: newest(linked.map((a) => statusOf(a)?.last_synced_at)),
          syncing: statuses.some((s) => s.syncing),
          syncs: configured ? linked.flatMap((a) => contactsSync(a, statusOf(a)) ?? []) : [],
        },
  );

  const parts: AccountPart[] | null =
    loaded || error
      ? accounts.map((a) => ({
          account: a.email,
          ...contactsTile(a, statusOf(a)),
          sync: configured ? contactsSync(a, statusOf(a)) : undefined,
          body: (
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
              onSendOn={() => asks.turnOn(a, a.sending === "paused")}
              onAskAgain={() => asks.turnOn(a, false)}
              onSendOff={() => asks.sendOff(a.email)}
              onPause={(paused) => asks.setPaused(a, paused)}
              onLists={(mode) => asks.listsChosen(a, mode)}
              onRemove={() => setRemoving(a)}
              newMode={newMode}
            />
          ),
        }))
      : null;

  return (
    // The anchor People's Import… lands on (through App's `openSettings`).
    <div
      id={onBoard ? undefined : CONNECTOR_ANCHORS.googleContacts}
      data-settings-section={onBoard ? undefined : true}
      data-help="settings-contacts"
    >
      <ServiceParts
        service="contacts"
        title="Google Contacts"
        about={{ title: say("What does Contacts do?"), body: <p>{CONTACTS_BLURB}</p> }}
        parts={parts}
        add={(account) =>
          !configured ? (
            <SignInFirst company="Google" to={say("link your contacts")} />
          ) : (
            <AddByBrowser
              account={account}
              company="Google"
              label={
                accounts.length === 0 || account !== null
                  ? say("Link a Google account")
                  : say("Link another account")
              }
              waiting={busy === `link:${account ?? "new"}`}
              disabled={anyBusy}
              onAdd={() => void link(newMode, account ?? undefined)}
            >
              <ContactsModeChoice
                name="contacts-new-mode"
                provider="google"
                legend={say("How should PM use these contacts?")}
                current={newMode}
                onSelect={setNewMode}
                disabled={anyBusy}
              />
            </AddByBrowser>
          )
        }
        notes={
          <>
            {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
            <GoogleGrantNote outcome={grantOutcome?.service === "contacts" ? grantOutcome : null} />
            {apiDisabled ? (
              <Callout className="mt-2">
                <p>
                  {linkFailed
                    ? sayWith(
                        "PM couldn't link your Google account yet: the <span>Google People API</span> isn't turned on in your Google Cloud project yet.",
                        { span: (c) => <span className="font-medium">{c}</span> },
                      )
                    : sayWith(
                        "Your Google account is linked, but the <span>Google People API</span> isn't turned on in your Google Cloud project yet.",
                        { span: (c) => <span className="font-medium">{c}</span> },
                      )}
                </p>
                <p className="mt-1">
                  <a
                    href={apiDisabled.enableUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent-text underline hover:brightness-110"
                  >
                    {say("Turn on the Google People API")}
                  </a>
                  {linkFailed
                    ? ` ${say("(with your project selected), give it a minute, then link again.")}`
                    : ` ${say("(with your project selected), give it a minute, then Sync now.")}`}
                </p>
              </Callout>
            ) : (
              error && (
                <Callout as="p" className="mt-2">
                  {error}
                </Callout>
              )
            )}
          </>
        }
      />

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
      {asks.dialogs}
    </div>
  );
}

/** Copy once or Keep in sync, each in a line; what they do in full is behind the ?. */
export function ContactsModeChoice({
  name,
  provider,
  legend,
  current,
  onSelect,
  liveNote,
  busy,
  disabled = false,
  onceDisabled = disabled,
  liveDisabled = disabled,
}: {
  name: string;
  provider: string;
  legend: string;
  current: ContactsMode;
  onSelect: (mode: ContactsMode) => void;
  /** A further line under Keep in sync. */
  liveNote?: string;
  busy?: boolean;
  disabled?: boolean;
  onceDisabled?: boolean;
  liveDisabled?: boolean;
}) {
  const words = modeWords(provider);
  return (
    <fieldset className="conn-group">
      <legend className="flex items-center gap-1 text-sm text-ink2">
        {legend}
        <Explain title={say("Copy once or keep in sync?")}>
          {(["once", "live"] as const).map((mode) => (
            <p key={mode}>
              <span className="font-medium text-ink">{words[mode].label}</span>:{" "}
              {words[mode].detail}
            </p>
          ))}
        </Explain>
      </legend>
      <div className="conn-choices">
        {(["once", "live"] as const).map((mode) => (
          <RadioChoice
            key={mode}
            name={name}
            value={mode}
            current={current}
            onSelect={onSelect}
            label={words[mode].label}
            detail={MODE_SHORT[mode]}
            note={mode === "live" ? liveNote : undefined}
            busy={busy}
            disabled={mode === "once" ? onceDisabled : liveDisabled}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** One linked account of any provider: its address, its status, the Sync switch, how it is used,
 *  its lists, whether PM sends for it and its menu. */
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
  /** The browser sign-in is open because Keep in sync was chosen for this account (never Apple). */
  switchingToLive: boolean;
  newMode: ContactsMode;
  onSwitchMode: (mode: ContactsMode) => void;
  onLink: (mode: ContactsMode) => void;
  /** The sending switch's three, which a provider PM only reads has no use for. */
  onSendOn?: () => void;
  onAskAgain?: () => void;
  onSendOff?: () => void;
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
  const labelId = `contacts-send-${a.provider}-${a.email}`;
  const sending = a.sending;
  const apple = a.provider === "icloud";
  const google = a.provider === "google";
  const waitingFor = say("Waiting for {provider}…", { provider: providerCompany(a.provider) });
  // Two providers' rows at one address must not share a radio group.
  const radios = `contacts-mode-${google ? "" : `${a.provider}-`}${a.email}`;
  const paused = a.paused_since !== null;
  const sync = configured ? contactsSync(a, status) : undefined;
  const syncId = `contacts-sync-${a.provider}-${a.email}`;
  return (
    <div>
      {title && <h4 className="text-sm font-semibold text-ink">{title}</h4>}
      <div className="conn-bar">
        <div className="min-w-0 flex-1 basis-40">
          {/* Status lines are never folded: a sign-out or an offline account must be seen. */}
          {line && (
            <p
              data-help={reconnect && !apple ? "connectors-google-multiaccount" : undefined}
              className={`text-xs ${reconnect ? "text-st-due" : "text-ink3"}`}
            >
              {line}
            </p>
          )}
          {changes > 0 && <p className="mt-0.5 text-xs text-ink3">{changesWords(changes)}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {reconnect && (
            <Button
              size="sm"
              variant="secondary"
              disabled={anyBusy || !configured}
              onClick={() => onLink(a.mode ?? newMode)}
            >
              {busy === `link:${a.email}` ? waitingFor : say("Reconnect")}
            </Button>
          )}
          {sync && <SyncButton item={sync} syncing={status?.syncing} disabled={anyBusy} />}
          <Popover
            ariaLabel={say("Actions for {email}", { email: a.email })}
            trigger={({ open, toggle }) => (
              <Button
                ref={menuRef}
                variant="tertiary"
                size="sm"
                aria-haspopup="true"
                aria-expanded={open}
                aria-label={say("Actions for {email}", { email: a.email })}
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
                    {say("Copy again")}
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
                  {say("Remove…")}
                </Button>
              </div>
            )}
          </Popover>
        </div>
      </div>

      {a.mode === null && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-xs text-ink3">{notSyncingWords(a)}</p>
          <Button
            size="sm"
            variant="secondary"
            disabled={anyBusy || !configured}
            onClick={() => onLink(newMode)}
          >
            {say("Link again")}
          </Button>
        </div>
      )}

      <div className="conn-body">
        <div>
          {live && (
            <div className="conn-row">
              <span id={syncId} className="text-sm text-ink2">
                {say("Sync")}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-xs text-ink3">
                  {paused ? SYNC_WORDS.paused : SYNC_WORDS.on}
                </span>
                <Toggle
                  checked={!paused}
                  aria-labelledby={syncId}
                  // Not `disabled` while busy, here and at the other switch and choices: a question that
                  // was answered gives focus back to them as the work begins.
                  busy={anyBusy}
                  disabled={reconnect}
                  onChange={(next) => onPause(!next)}
                />
              </span>
            </div>
          )}

          {a.mode !== null && (
            <ContactsModeChoice
              name={radios}
              provider={a.provider}
              legend={say("How PM uses them")}
              current={a.mode}
              onSelect={onSwitchMode}
              // Only where the choice can be made: without Google sign-in set up it is disabled.
              liveNote={
                a.mode === "once" && configured
                  ? switchingToLive
                    ? waitingFor
                    : apple
                      ? passwordHeld
                        ? undefined
                        : APPLE_LIVE_NEEDS_PASSWORD
                      : signsInAgainWords(a.provider)
                  : undefined
              }
              busy={anyBusy}
              onceDisabled={reconnect && a.mode === "live"}
              liveDisabled={!configured}
            />
          )}
        </div>
        {a.mode !== null && (
          <div>
            <ContactsListsChoice account={a} busy={anyBusy} onChoose={onLists} />

            {live && a.signed_in && canSendTo(a.provider) && (
              <div
                className="conn-group"
                data-help={apple ? "settings-apple-writing" : "settings-contacts-writing"}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-1">
                    <span id={labelId} className="text-sm text-ink2">
                      {sendSwitchWords(a.provider)}
                    </span>
                    <Explain title={say("What does PM send?")}>
                      <p>{consentNote(a.provider)}</p>
                    </Explain>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-xs text-ink3">{SENDING_WORDS[sending]}</span>
                    <Toggle
                      checked={sending === "on" || sending === "needs_consent"}
                      aria-labelledby={labelId}
                      busy={anyBusy}
                      disabled={reconnect || paused}
                      onChange={(next) => (next ? onSendOn?.() : onSendOff?.())}
                    />
                  </span>
                </div>
                {paused && <p className="text-xs text-ink3">{SENDING_WAITS}</p>}
                {sending === "needs_consent" && !paused && (
                  <div>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-disabled={anyBusy || undefined}
                      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      onClick={() => {
                        if (!anyBusy) onAskAgain?.();
                      }}
                    >
                      {busy === `sending:${a.email}`
                        ? say("Waiting for Google…")
                        : say("Ask Google again…")}
                    </Button>
                  </div>
                )}
                {/* Beside the switch, never folded: it is what turning it on lets PM do. The whole list is
              behind the ?. */}
                <p className="text-xs text-ink3">
                  {!apple && sending !== "on" && `${GOOGLE_WILL_ASK} `}
                  {consentShort(a.provider)}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
