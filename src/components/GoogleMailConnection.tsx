// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Google → Gmail: which accounts' mail PM reads. The mail itself is in the Mail
// tab. PM only reads the mailbox until "Turn on filing", which asks Google to let it change labels, or
// "Turn on everything", which asks for filing, sending and rules together.

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import { linkGoogleMail, mailOverview, onMailChanged, unlinkGoogleMail } from "../lib/ipc";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { gmailApiOff, mailboxState } from "../lib/mail";
import { GOOGLE_PAGES } from "../lib/providerPages";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { MailAccount } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { newest, useConnectorSummary } from "./connectorSummary";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { GoogleOwnProjectConnect } from "./GoogleOwnProjectConnect";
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
import { say } from "../kit/lib/words";

/** What "Turn on everything" asks for beside reading. */
const ALL = { filing: true, sending: true, rules: true };

const GmailApiLink = () => (
  <a
    href={GOOGLE_PAGES.gmailApi}
    target="_blank"
    rel="noreferrer"
    className="text-accent-text underline hover:brightness-110"
  >
    {say("Open the Gmail API")}
  </a>
);

export function GoogleMailConnection({
  configured,
  refreshSignal,
  grantOutcome,
  onGrantOutcome,
}: {
  /** The shared Google sign-in is set up. */
  configured: boolean;
  /** Bumped when it is saved or cleared: clearing it takes every account's mail away. */
  refreshSignal: number;
  grantOutcome: GoogleGrantOutcome | null;
  onGrantOutcome: (outcome: GoogleGrantOutcome | null) => void;
}) {
  const [accounts, setAccounts] = useState<MailAccount[] | null>(useLastRead("mail.gmail", null));
  useKeepRead("mail.gmail", accounts);
  const [readError, setReadError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const { busy, error, run: runBusy } = useBusyRun();
  const onBoard = useOnBoard();
  // Linking asks for everything PM can do with mail, not just for reading it.
  const [whole, setWhole] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const all = await mailOverview();
      setAccounts((all ?? []).filter((a) => a.provider === "gmail"));
      setReadError(null);
    } catch (e) {
      setReadError(String(e));
    }
  }, []);
  // Read on opening, and as a sync moves on: the rows tell how far it is.
  useEffect(() => {
    void refresh();
    return subscribeUntilCleanup(() => onMailChanged(() => void refresh()));
  }, [refresh, refreshSignal]);

  const run = (label: string, fn: () => Promise<void>) => {
    onGrantOutcome(null);
    return runBusy(label, async () => {
      await fn();
      await refresh();
    });
  };
  const link = (reconnect?: string) =>
    run(reconnect ?? "link", async () => {
      await linkGoogleMail(reconnect ? { reconnect } : { ...(whole && ALL), adding: true });
    });
  const turnOnFiling = (email: string) =>
    run(`filing:${email}`, async () => {
      await linkGoogleMail({ reconnect: email, filing: true });
    });
  const turnOnAll = (a: MailAccount) =>
    run(`all:${a.owner}`, async () => {
      await allowWholeMail(a);
    });
  const remove = (email: string) =>
    run(`remove:${email}`, async () => {
      const out = await unlinkGoogleMail(email);
      onGrantOutcome({
        service: "mail",
        email,
        keptFor: out.kept_for,
        contactsWrite: out.contacts_write,
      });
    });

  const list = accounts ?? [];
  useConnectorSummary(
    "google-mail",
    accounts === null && readError === null
      ? null
      : {
          names: list.map((a) => a.address),
          attention: list.some((a) => a.needs_reconnect)
            ? say("Reconnect Gmail")
            : list.some((a) => a.live.error)
              ? say("Gmail has an error")
              : null,
          lastSync: newest(list.map((a) => a.last_synced_at)),
          syncing: list.some((a) => a.live.reading),
          syncs: list.flatMap((a) => mailSync(a) ?? []),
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
                    {!a.needs_reconnect && gmailApiOff(a.live.error) && (
                      <>
                        {" "}
                        <GmailApiLink />
                      </>
                    )}
                  </span>
                }
              >
                {a.needs_reconnect && (
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    aria-label={say("Reconnect {address}", { address: a.address })}
                    onClick={() => void link(a.owner)}
                  >
                    {busy === a.owner ? say("Waiting for Google…") : say("Reconnect")}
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
                      ? say("Waiting for Google…")
                      : say("Turn on filing")}
                  </Button>
                )}
              </WholeMailRow>
            </>
          ),
        }));

  return (
    <div
      id={onBoard ? undefined : CONNECTOR_ANCHORS.googleMail}
      data-settings-section={onBoard ? undefined : true}
      data-help="settings-gmail"
    >
      <ServiceParts
        service="mail"
        title="Gmail"
        about={{
          title: say("How Gmail works"),
          body: (
            <>
              <p>
                {say(
                  "PM reads your mail into the Mail tab: who wrote, the subject and the date of all of it, and the text of the last 90 days, encrypted on this computer and in no backup. It never deletes mail for good, and sends only what you write in the Mail tab and press Send on, once you turned sending on there.",
                )}
              </p>
              <p>
                {say(
                  "Google asks you to let PM view your messages and see your labels. Leave both ticked. With Turn on everything it asks for filing, sending and rules on the same page, so you won’t be asked again. PM still sends only what you press Send on.",
                )}
              </p>
              <p>
                {say(
                  "Turn on filing lets PM move a mail to a label when you press it in the Mail tab, and mark it read in Gmail when you read it in PM. Google then also asks to let PM change your mail’s labels and make new ones. Until then PM only reads. A rule that runs in Gmail itself is a filter there: Google asks once to let PM make and delete those.",
                )}
              </p>
            </>
          ),
        }}
        parts={parts}
        add={(account) => (
          <>
            {configured ? (
              <AddByBrowser
                account={account}
                company="Google"
                label={
                  list.length > 0 && account === null
                    ? say("Link another Gmail account")
                    : say("Link Gmail")
                }
                waiting={busy === (account ?? "link")}
                disabled={busy !== null}
                onAdd={() => void link(account ?? undefined)}
              >
                <EverythingTick
                  checked={whole}
                  disabled={busy !== null}
                  onChange={setWhole}
                  otherwise={say("PM only reads it. Leave both of Google’s boxes ticked.")}
                  ticked={say(
                    "Filing, sending and rules too. Leave every box Google shows ticked.",
                  )}
                />
              </AddByBrowser>
            ) : (
              <SignInFirst company="Google" to={say("link Gmail")} />
            )}
            <GoogleOwnProjectConnect
              service="mail"
              working={list.flatMap((a) => (a.needs_reconnect ? [] : a.owner))}
              connect={(clientId, clientSecret, projectOf) =>
                linkGoogleMail({ clientId, clientSecret, projectOf, ...(whole && ALL) })
              }
              disabled={busy !== null}
              onConnected={() => {
                onGrantOutcome(null);
                return refresh();
              }}
            />
          </>
        )}
        notes={
          <>
            {(error ?? readError) && (
              <Callout as="p" className="mt-2">
                {error ?? readError}
              </Callout>
            )}
            <GoogleGrantNote outcome={grantOutcome?.service === "mail" ? grantOutcome : null} />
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
          "PM deletes its copy of the mail of {removing}, what you wrote and haven't sent from it, and its Gmail sign-in. Your mailbox stays as it is, and you can link it again.",
          { removing },
        )}
      </ConfirmDialog>
    </div>
  );
}
