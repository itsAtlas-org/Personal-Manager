// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mail at any other provider in Settings (#1500): type the address, PM looks for its mail server, then the
// password. Also sign in again, stop sending, and remove it. The mail itself is in the Mail tab, where the person
// turns sending on with the first mail they write (mail/SendingServer.tsx).

import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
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
import { StopSending } from "./mail/StopSending";
import { say, sayAs } from "../kit/lib/words";

const OWN_PASSWORD = (who: string, where: string) =>
  say("{who} wants an app password here, not your usual one. You make it {where}.", { who, where });
const IMAP_ON = (who: string) =>
  say("{who} lets PM in only after you turn on access by POP3 and IMAP in its own settings.", {
    who,
  });

/** What to know about a provider's password before typing one. */
const KNOWN: Record<NonNullable<MailServerFound["known"]>, string> = {
  yahoo: OWN_PASSWORD("Yahoo", say("in your Yahoo account, under Security")),
  aol: OWN_PASSWORD("AOL", say("in your AOL account, under Security")),
  fastmail: say("{ownpassword} Its Basic plan has none.", {
    ownpassword: OWN_PASSWORD("Fastmail", say("in Fastmail’s settings")),
  }),
  gmx: IMAP_ON("GMX"),
  web_de: IMAP_ON("WEB.DE"),
  zoho: say(
    "Turn on IMAP in Zoho Mail’s settings first. With two-step sign-in, use an app password. An organisation’s mail is often at imappro.zoho.com.",
  ),
  virgin: OWN_PASSWORD(say("Virgin Media"), say("in My Virgin Media")),
};
const ANY = say(
  "If you sign in with a second step, your provider probably wants an app password, which you make in its settings.",
);

export function ServerMailConnection() {
  const [accounts, setAccounts] = useState<MailAccount[] | null>(useLastRead("mail.server", null));
  useKeepRead("mail.server", accounts);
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
            ? say("PM can’t sign in to a mailbox")
            : readError !== null
              ? say("Email has an error")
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
                      ? say("Its server didn’t take the password. The mail already here is kept.")
                      : mailboxState(a)}
                  </span>
                }
              >
                {a.needs_reconnect && a.server && again !== a.owner && (
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    aria-label={say("Reconnect {address}", { address: a.address })}
                    onClick={() => setAgain(a.owner)}
                  >
                    {say("Reconnect")}
                  </Button>
                )}
                <MailSync account={a} disabled={busy !== null} />
                <AssistantReads account={a} />
                <StopSending account={a} />
                <Button
                  variant="tertiary"
                  size="sm"
                  disabled={busy !== null}
                  aria-label={say("Remove the mail of {address}", { address: a.address })}
                  onClick={() => setRemoving(a.owner)}
                >
                  {say("Remove")}
                </Button>
              </PartBar>
              {!a.can_file && a.last_synced_at !== null && !a.needs_reconnect && (
                <p className="text-xs text-ink3">
                  {say("Its server can’t move mail in one step, so PM doesn’t move mail there.")}
                </p>
              )}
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
        title={say("Another provider")}
        about={{
          title: say("How other providers work"),
          body: (
            <>
              <p>
                {say(
                  "PM reads the mailbox into the Mail tab: who wrote, the subject and the date of all of it, and the text of the last 90 days, encrypted on this computer and in no backup. It moves a mail when you press a folder, if the mailbox’s server can do that in one step, and sends what you press Send on, once you turn on sending. Delete puts a mail in the mailbox’s own bin, and PM never deletes any for good.",
                )}
              </p>
              <p>
                {say(
                  "PM keeps the password in this computer’s keychain and gives it only to the server you name, and to the server for sending you see when you turn on sending, over an encrypted connection, after checking that it is that server.",
                )}
              </p>
              <p>
                {say(
                  "Gmail, Outlook and iCloud have their own places here, also for work or school addresses they run. Proton Mail, Tuta and HEY can’t be linked: Tuta and HEY let only their own apps in, and Proton only through its Bridge, which PM can’t use yet.",
                )}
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
                {say(
                  "Removed the mail of {removed}, and its password. If you made an app password for PM, you can delete it at your provider too.",
                  { removed },
                )}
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
        title={say("Remove this mail from PM?")}
        danger
        confirmLabel={say("Remove")}
        onConfirm={() => {
          const address = removing;
          setRemoving(null);
          if (address !== null) void remove(address);
        }}
        onClose={() => setRemoving(null)}
      >
        {say(
          "PM deletes its copy of the mail of {removing}, and the password. Your mailbox stays as it is, and you can link it again.",
          { removing },
        )}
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
      aria-label={say("Link a mailbox")}
      onSubmit={(e) => {
        e.preventDefault();
        void run("find", async () => setFound(await findMailServer(address.trim())));
      }}
    >
      <p className="text-xs text-ink3">
        {say("Yahoo, Fastmail, your work or school, or your own domain.")}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1 text-xs text-ink3">
          {more ? say("Another email address") : say("Email address")}
          <Input
            type="email"
            autoComplete="off"
            spellCheck={false}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy !== null || address.trim() === ""}>
          {busy ? say("Looking for its server…") : sayAs("go on", "Next")}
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
      aria-label={
        fixed
          ? say("Reconnect {address}", { address: found.address })
          : say("Link {address}", { address: found.address })
      }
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
              ? say(
                  "PM found no mail server for this address. Its name is in your provider’s help, under IMAP. It often begins with imap.",
                )
              : found.known
                ? KNOWN[found.known]
                : ANY}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-ink3">
              {say("Mail server (IMAP)")}
              <Input
                ref={serverField}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={say("imap.example.org")}
                value={server}
                onChange={(e) => setServer(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-ink3">
              {say("User name")}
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
        {fixed ? say("New password") : say("Password")}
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
        {say(
          "PM keeps it in this computer’s keychain and gives it only to {x}, over an encrypted connection. If you turn on sending, the server for that gets it too.",
          { x: server.trim() || say("this server") },
        )}
      </p>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!ready}>
          {busy ? say("Asking the server…") : fixed ? say("Reconnect") : say("Link")}
        </Button>
        <Button type="button" variant="tertiary" disabled={busy !== null} onClick={onBack}>
          {fixed ? say("Cancel") : say("Back")}
        </Button>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </form>
  );
}
