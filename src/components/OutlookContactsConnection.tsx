// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Microsoft > Contacts: the Microsoft accounts whose contacts PM reads into
// People. Each account is Google's block (`AccountBlock`) less the sending switch, because PM only reads
// Outlook: Sync (On or Paused), Copy once or Keep in sync, what becomes of its categories, a status line
// that is never folded, and Copy again and Remove… in its menu.
//
// Nothing here touches a person. The sign-in lives in the backend, and Microsoft gives an app no way to
// take its own permission back, so the block always says where the user can.

import { useState } from "react";
import {
  forgetOutlookContactsLinks,
  linkOutlookContacts,
  stopOutlookContacts,
  switchOutlookContactsToCopyOnce,
} from "../lib/ipc";
import { contactsWaiting, needsReconnect, OUTLOOK_BLURB } from "../lib/contactsWords";
import { MICROSOFT_APPS_URL } from "../lib/providerPages";
import type { ContactsAccount, ContactsMode } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { useSyncEnd } from "../lib/syncQueue";
import { AccountBlock, ContactsModeChoice } from "./ContactsConnection";
import { ContactsRemoveDialog } from "./ContactsRemoveDialog";
import { newest, useConnectorSummary } from "./connectorSummary";
import { statusOf as statusIn, useContactsState } from "./people/useContactsState";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { contactsSync, contactsTile } from "./connectors/tiles";
import { useOnBoard } from "./connectors/board";
import {
  AddByBrowser,
  ServiceParts,
  SignInFirst,
  type AccountPart,
} from "./connectors/ServiceParts";
import { Callout } from "./ui";
import { useContactsAsks } from "./useContactsAsks";
import { say, sayCount } from "../kit/lib/words";

const HELP = "settings-outlook-contacts";

export function OutlookContactsConnection({
  configured,
  refreshSignal = 0,
}: {
  /** The Microsoft sign-in (the shared client) is set up. Without it nothing can be linked. */
  configured: boolean;
  refreshSignal?: number;
}) {
  const contacts = useContactsState(refreshSignal);
  const onBoard = useOnBoard();
  const { busy, error, setError, run: runBusy } = useBusyRun();
  const [note, setNote] = useState<string | null>(null);
  // The mode a NEW link is made in. Copy once first: it leaves no standing access.
  const [newMode, setNewMode] = useState<ContactsMode>("once");
  const [removing, setRemoving] = useState<ContactsAccount | null>(null);
  // The mode the sign-in now open was asked for: only a switch to Keep in sync says so under that choice.
  const [linkingMode, setLinkingMode] = useState<ContactsMode | null>(null);

  const { loaded } = contacts;
  const accounts = contacts.accounts.filter((a) => a.provider === "microsoft");
  const statuses = contacts.statuses.filter((s) => s.provider === "microsoft");
  const statusOf = (a: ContactsAccount) => statusIn(statuses, a);
  const anyBusy = busy != null;

  function run(label: string, fn: () => Promise<void>) {
    setNote(null);
    return runBusy(label, fn);
  }

  // Link (or reconnect, copy again, switch to Keep in sync): Microsoft's page opens in the browser. The
  // first read runs in the background; the status line fills in as it lands.
  const link = (mode: ContactsMode, email?: string) => {
    setLinkingMode(mode);
    return run(`link:${email ?? "new"}`, async () => {
      const account = await (email === undefined
        ? linkOutlookContacts(mode, undefined, true)
        : linkOutlookContacts(mode, email));
      setNote(say("Linked {email}. PM is reading its contacts now.", { email: account.email }));
      contacts.reloadSettling();
    });
  };

  const switchToCopyOnce = (email: string) =>
    run(`mode:${email}`, async () => {
      await switchOutlookContactsToCopyOnce(email);
      contacts.reload();
    });

  const stop = (email: string) =>
    run(`stop:${email}`, async () => {
      await stopOutlookContacts(email);
      contacts.reload();
    });

  const forget = (email: string) =>
    run(`forget:${email}`, async () => {
      const { people } = await forgetOutlookContactsLinks(email);
      // A person can hold several links, and a deleted contact's is one too: links, never people.
      setNote(
        sayCount(
          people,
          "PM forgot {n} link to Outlook contacts for {email}. Nobody was deleted.",
          "PM forgot {n} links to Outlook contacts for {email}. Nobody was deleted.",
          { email },
        ),
      );
      contacts.reload();
    });

  useSyncEnd("outlook-contacts", contacts.reloadSettling);

  const asks = useContactsAsks({
    provider: "microsoft",
    run,
    setNote,
    setError,
    reload: contacts.reload,
    reloadSettling: contacts.reloadSettling,
  });

  const linked = accounts.filter((a) => a.mode !== null);
  // `linked` only: an account kept for its person links alone is not connected.
  useConnectorSummary(
    "microsoft-contacts",
    !loaded && !error
      ? null
      : {
          names: linked.map((a) => a.email),
          attention:
            [
              accounts.some((a) => needsReconnect(a, statusOf(a)))
                ? say("Contacts needs you to reconnect")
                : null,
              error || statuses.some((s) => s.error) ? say("Contacts has an error") : null,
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
                void (mode === "once" ? switchToCopyOnce(a.email) : link(mode, a.email))
              }
              onLink={(mode) => void link(mode, a.email)}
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
      id={onBoard ? undefined : CONNECTOR_ANCHORS.outlookContacts}
      data-settings-section={onBoard ? undefined : true}
      data-help={HELP}
    >
      <ServiceParts
        service="contacts"
        title={say("Outlook Contacts")}
        about={{
          title: say("What does Outlook Contacts do?"),
          body: (
            <>
              <p>{OUTLOOK_BLURB}</p>
              <p>
                {say(
                  "Contacts in folders you made come in too, but the folders themselves don’t. Categories can come in as labels.",
                )}
              </p>
              <p>
                {say("To take PM off Microsoft’s own list of apps, go to")}{" "}
                <a
                  href={MICROSOFT_APPS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-ink2"
                >
                  {say("account.live.com")}
                </a>
                .
              </p>
            </>
          ),
        }}
        parts={parts}
        add={(account) =>
          !configured ? (
            <SignInFirst company="Microsoft" to={say("link your contacts")} />
          ) : (
            <AddByBrowser
              account={account}
              company="Microsoft"
              label={
                accounts.length === 0 || account !== null
                  ? say("Link a Microsoft account")
                  : say("Link another account")
              }
              waiting={busy === `link:${account ?? "new"}`}
              disabled={anyBusy}
              onAdd={() => void link(newMode, account ?? undefined)}
            >
              <ContactsModeChoice
                name="outlook-contacts-new-mode"
                provider="microsoft"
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
            {error && (
              <Callout as="p" className="mt-2">
                {error}
              </Callout>
            )}
          </>
        }
      />

      {removing && (
        <ContactsRemoveDialog
          account={removing}
          helpId={HELP}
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
