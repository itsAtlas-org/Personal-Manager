// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Outlook mail in Settings, under Microsoft: link a mailbox, see when PM last read it, sign in again,
// remove it. The mail itself is in the Mail tab. PM only reads a mailbox until filing, sending or rules are
// turned on, or everything at once.

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import { linkOutlookMail, mailOverview, onMailChanged, unlinkOutlookMail } from "../lib/ipc";
import { mailboxState } from "../lib/mail";
import { MICROSOFT_APPS } from "../lib/providerPages";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { MailAccount } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { newest, useConnectorSummary } from "./connectorSummary";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { mailSync, mailTile } from "./connectors/tiles";
import { MailSync } from "./connectors/SyncButton";
import { useOnBoard } from "./connectors/board";
import {
  AddByBrowser,
  PartBar,
  ServiceParts,
  SignInFirst,
  type AccountPart,
} from "./connectors/ServiceParts";
import { Button, Callout, ConfirmDialog } from "./ui";
import { AssistantReads } from "./mail/AssistantLeave";
import { StopSending } from "./mail/StopSending";
import { EverythingTick, WholeMailRow } from "./mail/WholeMail";
import { allowWholeMail } from "./mail/allowMail";
import { say, sayWith } from "../kit/lib/words";

const ALL = { filing: true, sending: true, rules: true };
const LINK = "text-accent-text underline hover:brightness-110";

export function OutlookMailConnection({
  configured,
  refreshSignal = 0,
}: {
  /** The Microsoft sign-in above is set up. */
  configured: boolean;
  /** Bumped when that sign-in was saved or cleared, which takes the mailboxes along. */
  refreshSignal?: number;
}) {
  const [accounts, setAccounts] = useState<MailAccount[] | null>(useLastRead("mail.outlook", null));
  useKeepRead("mail.outlook", accounts);
  // The address whose Remove is asked about, and the one that was removed last.
  const [removing, setRemoving] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const { busy, error, run } = useBusyRun();
  const onBoard = useOnBoard();
  // Linking asks for everything PM can do with mail, not just for reading it.
  const [whole, setWhole] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setAccounts((await mailOverview()).filter((a) => a.provider === "outlook"));
      setReadError(null);
    } catch (e) {
      setReadError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshSignal]);
  useEffect(() => subscribeUntilCleanup(() => onMailChanged(() => void refresh())), [refresh]);

  const link = (reconnect: string | null) =>
    run(`link:${reconnect ?? ""}`, async () => {
      setRemoved(null);
      await linkOutlookMail(
        reconnect === null ? { ...(whole && ALL), adding: true } : { reconnect },
      );
      await refresh();
    });

  const turnOnFiling = (email: string) =>
    run(`filing:${email}`, async () => {
      setRemoved(null);
      await linkOutlookMail({ reconnect: email, filing: true });
      await refresh();
    });

  const turnOnAll = (a: MailAccount) =>
    run(`all:${a.owner}`, async () => {
      setRemoved(null);
      await allowWholeMail(a);
      await refresh();
    });

  const remove = (email: string) =>
    run("remove", async () => {
      await unlinkOutlookMail(email);
      setRemoved(email);
      await refresh();
    });

  const linked = accounts ?? [];
  const signedOut = linked.some((a) => a.needs_reconnect);
  useConnectorSummary(
    "microsoft-mail",
    accounts === null && readError === null
      ? null
      : {
          names: linked.map((a) => a.address),
          attention: signedOut
            ? say("PM can’t sign in to an Outlook mailbox")
            : readError !== null
              ? say("Outlook Mail has an error")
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
                      ? say("PM is signed out. The mail already here is kept.")
                      : mailboxState(a)}
                  </span>
                }
              >
                {a.needs_reconnect && (
                  <Button
                    size="sm"
                    disabled={busy !== null || !configured}
                    aria-label={say("Reconnect {address}", { address: a.address })}
                    onClick={() => void link(a.owner)}
                  >
                    {busy === `link:${a.owner}` ? say("Waiting for Microsoft…") : say("Reconnect")}
                  </Button>
                )}
                <MailSync account={a} disabled={busy !== null} />
                <StopSending account={a} />
                <AssistantReads account={a} />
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
              <WholeMailRow account={a} busy={busy} onTurnOn={() => void turnOnAll(a)}>
                {!a.can_file && (
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    aria-label={say("Turn on filing for {address}", { address: a.address })}
                    onClick={() => void turnOnFiling(a.owner)}
                  >
                    {busy === `filing:${a.owner}`
                      ? say("Waiting for Microsoft…")
                      : say("Turn on filing")}
                  </Button>
                )}
              </WholeMailRow>
            </>
          ),
        }));

  return (
    <div
      id={onBoard ? undefined : CONNECTOR_ANCHORS.microsoftMail}
      data-settings-section={onBoard ? undefined : true}
      data-help="settings-outlook-mail"
    >
      <ServiceParts
        service="mail"
        title={say("Outlook Mail")}
        about={{
          title: say("How Outlook Mail works"),
          body: (
            <>
              <p>
                {say(
                  "PM reads your mail into the Mail tab: who wrote, the subject and the date of all of it, and the text of the last 90 days, encrypted on this computer and in no backup. It never deletes mail for good. It sends only what you write in the Mail tab and press Send on, once you turned sending on there, and makes rules in Outlook only when you do under Rules.",
                )}
              </p>
              <p>
                {say(
                  "Turn on filing lets PM move a mail to a folder when you press it in the Mail tab, and mark it read in Outlook when you read it in PM. Microsoft then asks to let PM read and write your mail. Until then PM changes nothing, and a mail you read here stays unread in Outlook.",
                )}
              </p>
              <p>
                {sayWith(
                  "It works for outlook.com, Hotmail and Live, and for work or school accounts (Microsoft 365). Many organisations let only an admin allow an app that reads mail. If Microsoft says “Need admin approval”, ask yours to allow your app <span>Mail.Read</span>, Mail.ReadWrite if you want to file mail, Mail.Send if you want to send, and MailboxSettings.ReadWrite if you want rules that run in Outlook.",
                  { span: (c) => <span className="text-ink2">{c}</span> },
                )}
              </p>
            </>
          ),
        }}
        parts={parts}
        add={(account) =>
          configured ? (
            <AddByBrowser
              account={account}
              company="Microsoft"
              label={
                linked.length > 0 && account === null
                  ? say("Link another Outlook account")
                  : say("Link Outlook Mail")
              }
              waiting={busy === `link:${account ?? ""}`}
              disabled={busy !== null}
              onAdd={() => void link(account)}
            >
              <EverythingTick
                checked={whole}
                disabled={busy !== null}
                onChange={setWhole}
                otherwise={say("PM only reads it.")}
                ticked={say("Filing, sending and rules too, asked for together.")}
              />
            </AddByBrowser>
          ) : (
            <SignInFirst company="Microsoft" to={say("link Outlook Mail")} />
          )
        }
        notes={
          <>
            {removed !== null && (
              <p role="status" className="mt-2 text-xs text-ink3">
                {sayWith(
                  "Removed the mail of {removed}. Microsoft doesn’t let an app give back its own access. To take it away fully, use <personal>account.live.com</personal> for a personal account, or <work>myapps.microsoft.com</work> for a work or school one. That signs out OneDrive and Outlook Calendar on it too.",
                  {
                    removed,
                    personal: (c) => (
                      <a
                        href={MICROSOFT_APPS.personal}
                        target="_blank"
                        rel="noreferrer"
                        className={LINK}
                      >
                        {c}
                      </a>
                    ),
                    work: (c) => (
                      <a
                        href={MICROSOFT_APPS.work}
                        target="_blank"
                        rel="noreferrer"
                        className={LINK}
                      >
                        {c}
                      </a>
                    ),
                  },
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
          const email = removing;
          setRemoving(null);
          if (email !== null) void remove(email);
        }}
        onClose={() => setRemoving(null)}
      >
        {say(
          "PM deletes its copy of the mail of {removing}, what you wrote and haven't sent from it, and its Outlook Mail sign-in. Your mailbox stays as it is, and you can link it again.",
          { removing },
        )}
      </ConfirmDialog>
    </div>
  );
}
