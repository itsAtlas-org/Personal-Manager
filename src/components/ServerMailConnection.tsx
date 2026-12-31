// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mail at any other provider in Settings (#1500): type the address, PM looks for its mail server, then the
// password. Also sign in again, and remove it. The mail itself is in the Mail tab, where PM only reads it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  findMailServer,
  linkServerMail,
  mailOverview,
  onMailChanged,
  unlinkServerMail,
} from "../lib/ipc";
import { mailboxState } from "../lib/mail";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { MailAccount, MailServerFound } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { newest, useConnectorSummary } from "./connectorSummary";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { mailSync, mailTile } from "./connectors/tiles";
import { MailSync } from "./connectors/SyncButton";
import { useOnBoard } from "./connectors/board";
import { PartBar, ServiceParts, type AccountPart } from "./connectors/ServiceParts";
import { Button, Callout, ConfirmDialog, Input } from "./ui";
import { AssistantReads } from "./mail/AssistantLeave";

const OWN_PASSWORD = (who: string, where: string) =>
  `${who} wants an app password here, not your usual one. You make it ${where}.`;
const IMAP_ON = (who: string) =>
  `${who} lets PM in only after you turn on access by POP3 and IMAP in its own settings.`;

/** What to know about a provider's password before typing one. */
const KNOWN: Record<NonNullable<MailServerFound["known"]>, string> = {
  yahoo: OWN_PASSWORD("Yahoo", "in your Yahoo account, under Security"),
  aol: OWN_PASSWORD("AOL", "in your AOL account, under Security"),
  fastmail: `${OWN_PASSWORD("Fastmail", "in Fastmail’s settings")} Its Basic plan has none.`,
  gmx: IMAP_ON("GMX"),
  web_de: IMAP_ON("WEB.DE"),
  zoho: "Turn on IMAP in Zoho Mail’s settings first. With two-step sign-in, use an app password. An organisation’s mail is often at imappro.zoho.com.",
  virgin: OWN_PASSWORD("Virgin Media", "in My Virgin Media"),
};
const ANY =
  "If you sign in with a second step, your provider probably wants an app password, which you make in its settings.";

export function ServerMailConnection() {
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  // The one being signed in to again, the one whose Remove is asked about, and the one removed last.
  const [again, setAgain] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const { busy, error, run } = useBusyRun();
  const onBoard = useOnBoard();

  const refresh = useCallback(async () => {
    try {
      setAccounts((await mailOverview()).filter((a) => a.provider === "server"));
      setReadError(null);
    } catch (e) {
      setReadError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => subscribeUntilCleanup(() => onMailChanged(() => void refresh())), [refresh]);

  const linkedNow = async () => {
    setRemoved(null);
    setAgain(null);
    await refresh();
  };

  const remove = (address: string) =>
    run("remove", async () => {
      await unlinkServerMail(address);
      setRemoved(address);
      await refresh();
    });

  const linked = accounts ?? [];
  useConnectorSummary(
    "server-mail",
    accounts === null && readError === null
      ? null
      : {
          names: linked.map((a) => a.address),
          attention: linked.some((a) => a.needs_reconnect)
            ? "PM can’t sign in to a mailbox"
            : readError !== null
              ? "Email has an error"
              : null,
          lastSync: newest(linked.map((a) => a.last_synced_at)),
          syncing: linked.some((a) => a.live.reading),
          syncs: linked.flatMap((a) => mailSync(a) ?? []),
        },
  );

  const parts: AccountPart[] | null =
    accounts === null
      ? readError === null
        ? null
        : []
      : accounts.map((a) => ({
          account: a.address,
          ...mailTile(a),
          sync: mailSync(a),
          body: (
            <>
              <PartBar
                status={
                  <span className={a.needs_reconnect ? "text-st-due" : undefined}>
                    {a.needs_reconnect
                      ? "Its server didn’t take the password. The mail already here is kept."
                      : mailboxState(a)}
                  </span>
                }
              >
                {a.needs_reconnect && a.server && again !== a.owner && (
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    aria-label={`Reconnect ${a.address}`}
                    onClick={() => setAgain(a.owner)}
                  >
                    Reconnect
                  </Button>
                )}
                <MailSync account={a} disabled={busy !== null} />
                <AssistantReads account={a} />
                <Button
                  variant="tertiary"
                  size="sm"
                  disabled={busy !== null}
                  aria-label={`Remove the mail of ${a.address}`}
                  onClick={() => setRemoving(a.owner)}
                >
                  Remove
                </Button>
              </PartBar>
              {again === a.owner && a.server && (
                <PasswordForm
                  found={{ address: a.owner, server: a.server.place, known: null }}
                  name={a.server.name}
                  fixed
                  onLinked={linkedNow}
                  onBack={() => setAgain(null)}
                />
              )}
            </>
          ),
        }));

  return (
    <div
      id={onBoard ? undefined : CONNECTOR_ANCHORS.otherMail}
      data-settings-section={onBoard ? undefined : true}
      data-help="settings-server-mail"
    >
      <ServiceParts
        service="mail"
        title="Another provider"
        about={{
          title: "How other providers work",
          body: (
            <>
              <p>
                PM reads the mailbox into the Mail tab: who wrote, the subject and the date of all
                of it, and the text of the last 90 days, encrypted on this computer and in no
                backup. It only reads. It can&rsquo;t move or send mail there yet.
              </p>
              <p>
                PM keeps the password in this computer&rsquo;s keychain and gives it only to the
                server you name, over an encrypted connection, after checking that it is that
                server.
              </p>
              <p>
                Gmail, Outlook and iCloud have their own places here, also for work or school
                addresses they run. Proton Mail, Tuta and HEY can&rsquo;t be linked: Tuta and HEY
                let only their own apps in, and Proton only through its Bridge, which PM can&rsquo;t
                use yet.
              </p>
            </>
          ),
        }}
        parts={parts}
        add={() => again === null && <AddMailbox more={linked.length > 0} onLinked={linkedNow} />}
        notes={
          <>
            {removed !== null && (
              <p role="status" className="mt-2 text-xs text-ink3">
                Removed the mail of {removed}, and its password. If you made an app password for PM,
                you can delete it at your provider too.
              </p>
            )}
            {(error ?? readError) && (
              <Callout as="p" className="mt-2">
                {error ?? readError}
              </Callout>
            )}
          </>
        }
      />

      <ConfirmDialog
        open={removing !== null}
        title="Remove this mail from PM?"
        danger
        confirmLabel="Remove"
        onConfirm={() => {
          const address = removing;
          setRemoving(null);
          if (address !== null) void remove(address);
        }}
        onClose={() => setRemoving(null)}
      >
        PM deletes its copy of the mail of {removing}, and the password. Your mailbox stays as it
        is, and you can link it again.
      </ConfirmDialog>
    </div>
  );
}

/** The address first, then what PM found out about it and the password. */
function AddMailbox({ more, onLinked }: { more: boolean; onLinked: () => Promise<void> }) {
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<MailServerFound | null>(null);
  const { busy, error, run } = useBusyRun();

  if (found)
    return (
      <PasswordForm
        found={found}
        name={found.address}
        onLinked={async () => {
          setFound(null);
          setAddress("");
          await onLinked();
        }}
        onBack={() => setFound(null)}
      />
    );
  return (
    <form
      className="conn-add"
      aria-label="Link a mailbox"
      onSubmit={(e) => {
        e.preventDefault();
        void run("find", async () => setFound(await findMailServer(address.trim())));
      }}
    >
      <p className="text-xs text-ink3">
        Yahoo, Fastmail, your work or school, or your own domain. PM only reads the mail.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1 text-xs text-ink3">
          {more ? "Another email address" : "Email address"}
          <Input
            type="email"
            autoComplete="off"
            spellCheck={false}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy !== null || address.trim() === ""}>
          {busy ? "Looking for its server…" : "Next"}
        </Button>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </form>
  );
}

/** The server, the user name and the password. `fixed` for a mailbox PM has: only the password is new. */
function PasswordForm({
  found,
  name: firstName,
  fixed = false,
  onLinked,
  onBack,
}: {
  found: MailServerFound;
  name: string;
  fixed?: boolean;
  onLinked: () => Promise<void>;
  onBack: () => void;
}) {
  const [server, setServer] = useState(found.server ?? "");
  const [name, setName] = useState(firstName);
  const [secret, setSecret] = useState("");
  const { busy, error, run } = useBusyRun();
  const serverField = useRef<HTMLInputElement>(null);
  const secretField = useRef<HTMLInputElement>(null);
  // The field that is still to be filled in.
  const noServer = found.server === null;
  useEffect(() => {
    (noServer ? serverField : secretField).current?.focus();
  }, [noServer]);
  const ready = busy === null && server.trim() !== "" && secret !== "";

  return (
    <form
      className="conn-add"
      aria-label={fixed ? `Reconnect ${found.address}` : `Link ${found.address}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        const typed = secret;
        // Cleared as it goes: the page never keeps it.
        setSecret("");
        void run("link", async () => {
          await linkServerMail(found.address, server.trim(), name.trim(), typed);
          await onLinked();
        });
      }}
    >
      {!fixed && (
        <>
          <p className="text-sm text-ink">{found.address}</p>
          <p className="text-xs text-ink3">
            {noServer
              ? "PM found no mail server for this address. Its name is in your provider’s help, under IMAP. It often begins with imap."
              : found.known
                ? KNOWN[found.known]
                : ANY}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-ink3">
              Mail server (IMAP)
              <Input
                ref={serverField}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="imap.example.org"
                value={server}
                onChange={(e) => setServer(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink3">
              User name
              <Input
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </div>
        </>
      )}
      <label className="flex flex-col gap-1 text-xs text-ink3">
        {fixed ? "New password" : "Password"}
        <Input
          ref={secretField}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </label>
      <p className="text-xs text-ink4">
        PM keeps it in this computer&rsquo;s keychain and gives it only to{" "}
        {server.trim() || "this server"}, over an encrypted connection.
      </p>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!ready}>
          {busy ? "Asking the server…" : fixed ? "Reconnect" : "Link"}
        </Button>
        <Button type="button" variant="tertiary" disabled={busy !== null} onClick={onBack}>
          {fixed ? "Cancel" : "Back"}
        </Button>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </form>
  );
}
