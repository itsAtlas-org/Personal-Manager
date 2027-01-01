// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the send button stands until the person lets PM send from an account. Google and Microsoft are
// asked for that then, on their own page in the browser; Apple's app-specific password allows it already.
// A mailbox on a server the person named sends by another server, which PM shows first (SendingServer.tsx).

import { letMailSend, linkGoogleMail, linkOutlookMail } from "../../lib/ipc";
import type { MailAccount } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button, Callout } from "../ui";
import { OrEverything } from "./WholeMail";
import { SendingServer } from "./SendingServer";
import { allowWholeMail } from "./allowMail";
import { say } from "../../kit/lib/words";

const ASKS: Record<Exclude<MailAccount["provider"], "server">, { who: string; how: string }> = {
  gmail: { who: "Google", how: say("Google asks you to allow it once.") },
  outlook: { who: "Microsoft", how: say("Microsoft asks you to allow it once.") },
  icloud: { who: "Apple", how: say("PM uses the app-specific password it has.") },
};

export function TurnOnSending({ account }: { account: MailAccount }) {
  const { busy, error, run } = useBusyRun();
  if (account.provider === "server") return <SendingServer account={account} />;
  const { who, how } = ASKS[account.provider];
  const turnOn = async () => {
    if (account.provider === "gmail")
      await linkGoogleMail({ reconnect: account.owner, sending: true });
    else if (account.provider === "outlook")
      await linkOutlookMail({ reconnect: account.owner, sending: true });
    else await letMailSend(account.source_id, true);
  };
  return (
    <div className="flex flex-col gap-2" data-help="mail-send-on">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy !== null}
          onClick={() => void run("sending", turnOn)}
        >
          {busy ? say("Waiting for {who}…", { who }) : say("Turn on sending")}
        </Button>
        <OrEverything
          account={account}
          disabled={busy !== null}
          onTurnOn={() =>
            void run("everything", async () => {
              await allowWholeMail(account);
            })
          }
        />
        <span className="min-w-0 text-xs text-ink3">
          {say("For {address}. {how} Each mail still asks before it goes.", {
            address: account.address,
            how,
          })}
        </span>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </div>
  );
}
