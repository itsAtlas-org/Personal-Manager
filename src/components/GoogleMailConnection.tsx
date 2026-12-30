// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Google → Gmail: which accounts' mail PM reads. The mail itself is in the Mail
// tab. PM only reads the mailbox until "Turn on filing", which asks Google to let it change labels.

import { useCallback, useEffect, useState } from "react";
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

const GmailApiLink = () => (
  <a
    href={GOOGLE_PAGES.gmailApi}
    target="_blank"
    rel="noreferrer"
    className="text-accent-text underline hover:brightness-110"
  >
    Open the Gmail API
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
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const { busy, error, run: runBusy } = useBusyRun();
  const onBoard = useOnBoard();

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
      await linkGoogleMail({ reconnect });
    });
  const turnOnFiling = (email: string) =>
    run(`filing:${email}`, async () => {
      await linkGoogleMail({ reconnect: email, filing: true });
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
            ? "Reconnect Gmail"
            : list.some((a) => a.live.error)
              ? "Gmail has an error"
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
                      ? "PM is signed out. The mail already here is kept."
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
                    aria-label={`Reconnect ${a.address}`}
                    onClick={() => void link(a.owner)}
                  >
                    {busy === a.owner ? "Waiting for Google…" : "Reconnect"}
                  </Button>
                )}
                <MailSync account={a} disabled={busy !== null} />
                <StopSending account={a} />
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
              {!a.needs_reconnect && !a.can_file && (
                <div className="conn-row">
                  <div className="min-w-0 flex-1 basis-56">
                    <span className="text-sm text-ink2">Filing</span>
                    <p className="text-xs text-ink3">
                      PM only reads this mail. Google asks you to let it change labels.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    aria-label={`Turn on filing for ${a.address}`}
                    onClick={() => void turnOnFiling(a.owner)}
                  >
                    {busy === `filing:${a.owner}` ? "Waiting for Google…" : "Turn on filing"}
                  </Button>
                </div>
              )}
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
          title: "How Gmail works",
          body: (
            <>
              <p>
                PM reads your mail into the Mail tab: who wrote, the subject and the date of all of
                it, and the text of the last 90 days, encrypted on this computer and in no backup.
                It never deletes anything, and sends only what you write in the Mail tab and press
                Send on, once you turned sending on there.
              </p>
              <p>
                Google asks you to let PM view your messages and see your labels. Leave both ticked.
              </p>
              <p>
                Turn on filing lets PM move a mail to a label when you press it in the Mail tab.
                Google then also asks to let PM change your mail&rsquo;s labels and make new ones.
                Until then PM only reads. A rule that runs in Gmail itself is a filter there: Google
                asks once to let PM make and delete those.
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
                  list.length > 0 && account === null ? "Link another Gmail account" : "Link Gmail"
                }
                waiting={busy === (account ?? "link")}
                disabled={busy !== null}
                onAdd={() => void link(account ?? undefined)}
              >
                <p className="text-xs text-ink3">
                  Read your mail in PM. Google asks for two things: leave both ticked.
                </p>
              </AddByBrowser>
            ) : (
              <SignInFirst company="Google" to="link Gmail" />
            )}
            <GoogleOwnProjectConnect
              service="mail"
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
        title="Remove this mail from PM?"
        danger
        confirmLabel="Remove"
        onConfirm={() => {
          const email = removing;
          setRemoving(null);
          if (email !== null) void remove(email);
        }}
        onClose={() => setRemoving(null)}
      >
        PM deletes its copy of the mail of {removing}, what you wrote and haven't sent from it, and
        its Gmail sign-in. Your mailbox stays as it is, and you can link it again.
      </ConfirmDialog>
    </div>
  );
}
