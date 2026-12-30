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
  syncOutlookContactsNow,
} from "../lib/ipc";
import { contactsWaiting, modeWords, needsReconnect, OUTLOOK_BLURB } from "../lib/contactsWords";
import { MICROSOFT_APPS_URL } from "../lib/providerPages";
import type { ContactsAccount, ContactsMode } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { AccountBlock } from "./ContactsConnection";
import { ContactsRemoveDialog } from "./ContactsRemoveDialog";
import { newest, useConnectorSummary } from "./connectorSummary";
import { statusOf as statusIn, useContactsState } from "./people/useContactsState";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { Button, Callout, Explain, RadioChoice, Skeleton } from "./ui";
import { useContactsAsks } from "./useContactsAsks";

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
  const words = modeWords("microsoft");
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
      const account = await linkOutlookContacts(mode, email);
      setNote(`Linked ${account.email}. PM is reading its contacts now.`);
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
        `PM forgot ${people} ${
          people === 1 ? "link" : "links"
        } to Outlook contacts for ${email}. Nobody was deleted.`,
      );
      contacts.reload();
    });

  const syncNow = (email: string) =>
    run(`sync:${email}`, async () => {
      await syncOutlookContactsNow(email);
      contacts.reloadSettling();
    });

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
                ? "Contacts needs you to reconnect"
                : null,
              error || statuses.some((s) => s.error) ? "Contacts has an error" : null,
              ...contactsWaiting(linked, statuses),
            ]
              .filter(Boolean)
              .join(". ") || null,
          lastSync: newest(linked.map((a) => statusOf(a)?.last_synced_at)),
          syncing: statuses.some((s) => s.syncing),
        },
  );

  return (
    // The anchor People's Import… lands on (through App's `openSettings`).
    <div id={CONNECTOR_ANCHORS.outlookContacts} data-settings-section data-help={HELP}>
      <div className="flex items-center gap-1">
        <h4 className="text-sm font-semibold text-ink">Outlook Contacts</h4>
        <Explain title="What does Outlook Contacts do?">
          <p>{OUTLOOK_BLURB}</p>
          <p>
            Contacts in folders you made come in too, but the folders themselves don&rsquo;t.
            Categories can come in as labels.
          </p>
        </Explain>
      </div>

      {!configured && (
        <p className="mt-2 text-xs text-ink4">
          Set up <span className="text-ink2">Microsoft sign-in</span> above to link your contacts.
        </p>
      )}

      {configured && !loaded && (
        <div className="mt-3 flex flex-col gap-1.5">
          <Skeleton className="h-7 w-full" />
        </div>
      )}

      {accounts.length > 0 && (
        <ul className="mt-2 divide-y divide-rule">
          {accounts.map((a) => (
            <li key={a.email} className="py-2">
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
                onSync={() => void syncNow(a.email)}
                onPause={(paused) => asks.setPaused(a, paused)}
                onLists={(mode) => asks.listsChosen(a, mode)}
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
          {(["once", "live"] as const).map((mode) => (
            <RadioChoice
              key={mode}
              name="outlook-contacts-new-mode"
              value={mode}
              current={newMode}
              onSelect={setNewMode}
              label={words[mode].label}
              detail={words[mode].detail}
              disabled={anyBusy}
            />
          ))}
          <div className="mt-1">
            <Button
              variant={accounts.length === 0 ? "primary" : "secondary"}
              onClick={() => void link(newMode)}
              disabled={anyBusy}
            >
              {busy === "link:new"
                ? "Waiting for Microsoft…"
                : accounts.length === 0
                  ? "Link a Microsoft account"
                  : "Link another account"}
            </Button>
          </div>
        </div>
      )}

      {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
      {accounts.length > 0 && (
        <p className="mt-2 text-xs text-ink4">
          To take PM off Microsoft&rsquo;s own list of apps, go to{" "}
          <a
            href={MICROSOFT_APPS_URL}
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-ink2"
          >
            account.live.com
          </a>
          .
        </p>
      )}
      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}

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
